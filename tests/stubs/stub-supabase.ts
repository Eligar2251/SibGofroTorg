// =========================================================
// Тестовый двойник @/lib/supabase: in-memory «база» с цепочкой
// .from().select().eq().gte().lte().order() и await, как у supabase-js.
// Нужен, чтобы вызывать настоящие обработчики route.ts без Supabase.
// =========================================================

export interface StubTable {
  rows: Record<string, unknown>[];
}

/** Таблицы, которые подкладывает тест. */
export const STUB_DB: Record<string, StubTable> = {
  bank_payments: { rows: [] },
  counterparties: { rows: [] },
  warehouse_receipts: { rows: [] },
};

/** Журнал update-запросов — по нему тест проверяет exported_at. */
export const STUB_UPDATES: Array<{ table: string; values: Record<string, unknown>; filters: Record<string, unknown> }> = [];

/** Журнал insert-запросов (журнал действий админки и пр.). */
export const STUB_INSERTS: Array<{ table: string; values: Record<string, unknown> }> = [];

/**
 * Журнал удалений: какие строки и с каким фильтром удаляли.
 * Нужен, чтобы проверить порядок «сначала записали, потом удалили
 * устаревшие» — при обратном порядке есть окно, когда база пуста.
 */
export const STUB_DELETES: Array<{
  table: string;
  filters: Array<{ column: string; operator: string; value: unknown }>;
}> = [];

/**
 * Общая лента запросов в порядке выполнения. По ней видно, что шло
 * раньше: например, что строки записаны ДО удаления устаревших.
 */
export const STUB_OPS: Array<{
  op: "select" | "insert" | "upsert" | "update" | "delete";
  table: string;
}> = [];

/**
 * Колонки, на которых «база» должна отвечать ошибкой PGRST204
 * («column does not exist»). Нужно, чтобы проверить работу с базой без
 * миграций: обработчик обязан повторить запись без отсутствующей колонки.
 * По умолчанию список пуст — на остальные тесты не влияет.
 */
export const STUB_FAIL_ON_COLUMNS: string[] = [];

/** Таблицы, для которых имитируется PGRST205 («таблицы ещё нет — миграция не применена»). */
export const STUB_MISSING_TABLES: string[] = [];

/**
 * Колонки NOT NULL — стенд отвечает так же, как Postgres.
 *
 * Без этого тесты проходили бы там, где настоящая база отказала бы.
 * Живой пример: price_per_m2 в carton_calc_sheets объявлена NOT NULL,
 * и запись null в неё роняла запись всей пачки листов — база молча
 * уезжала в settings, а человек видел «таблицы недоступны».
 */
export const STUB_NOT_NULL: Record<string, string[]> = {
  carton_calc_sheets: [
    "name",
    "board_name",
    "w_mm",
    "l_mm",
    "area_m2",
    "price_per_m2",
    "sort_order",
    "is_active",
  ],
  carton_calc_dies: ["name", "a_mm", "b_mm", "sort_order", "is_active"],
};

/**
 * Таблицы, в которые запись падает с произвольной ошибкой — как от
 * прав доступа или от неожиданного отказа базы.
 */
export const STUB_FAIL_WRITES: string[] = [];

/**
 * Таблицы, в которые запись падает с отказом по уникальности
 * client_id — ровно так отвечает Postgres:
 *   duplicate key value violates unique constraint
 *   "idx_carton_calc_sheets_client_id"
 */
export const STUB_FAIL_DUPLICATE_CLIENT_ID: string[] = [];

/**
 * Максимум строк за один SELECT — как у PostgREST (db-max-rows).
 *
 * Нужен, чтобы проверить случай, когда общий список строк таблицы
 * прочитан не полностью: строка с нужным client_id в него не
 * попала, и без точечного поиска запись вставила бы вторую строку с
 * тем же идентификатором.
 */
export let STUB_MAX_ROWS: number | null = null;

/** Задать лимит строк за один SELECT (null — без ограничения). */
export function setStubMaxRows(value: number | null): void {
  STUB_MAX_ROWS = value;
}

/**
 * Строки, которые ПОЯВЛЯЮТСЯ в таблице в момент записи — как будто
 * их вставила другая сессия между чтением и записью.
 *
 * Нужны, чтобы проверить гонку: приложение прочитало таблицу, не
 * увидело этих строк, а запись упёрлась в занятый client_id. На
 * настоящей базе так ведёт себя второй администратор или фоновая
 * задача.
 */
export const STUB_GHOST_ROWS: Array<{
  table: string;
  row: Record<string, unknown>;
}> = [];

/**
 * Уникальные индексы по client_id — как в боевой базе.
 *
 * Без этого стенд принимал запись, которую настоящая база отвергала:
 * приложение вставляло вторую строку с тем же идентификатором и
 * думало, что всё записалось. Теперь стенд отвечает отказом — так же,
 * как Postgres.
 */
const CLIENT_ID_INDEX: Record<string, string> = {
  carton_calc_sheets: "idx_carton_calc_sheets_client_id",
  carton_calc_dies: "idx_carton_calc_dies_client_id",
};

export function resetStubDb(data: Record<string, Record<string, unknown>[]>) {
  for (const key of Object.keys(STUB_DB)) STUB_DB[key].rows = [];
  for (const [table, rows] of Object.entries(data)) {
    if (!STUB_DB[table]) STUB_DB[table] = { rows: [] };
    STUB_DB[table].rows = rows.map((r) => ({ ...r }));
  }
  STUB_UPDATES.length = 0;
  STUB_INSERTS.length = 0;
  STUB_DELETES.length = 0;
  STUB_OPS.length = 0;
  STUB_FAIL_ON_COLUMNS.length = 0;
  STUB_MISSING_TABLES.length = 0;
  STUB_FAIL_WRITES.length = 0;
  STUB_FAIL_DUPLICATE_CLIENT_ID.length = 0;
  STUB_MAX_ROWS = null;
  STUB_GHOST_ROWS.length = 0;
}

type Predicate = (row: Record<string, unknown>) => boolean;

/** Ошибка «колонки нет в схеме» — как отдаёт PostgREST. */
export interface StubDbError {
  code: string;
  message: string;
  /** Подробности — как у Postgres («Key (client_id)=(f-1) already exists.»). */
  details?: string;
  hint?: string;
}

/** Результат запроса в виде supabase-js: { data, error, count }. */
type StubResult = { data: any; error: StubDbError | null; count?: number | null };

class StubQuery implements PromiseLike<StubResult> {
  private table: string;
  private predicates: Predicate[] = [];
  private orders: Array<{ column: string; ascending: boolean }> = [];
  private mode: "select" | "update" | "insert" | "upsert" | "delete" = "select";
  private values: Record<string, unknown> = {};
  private inserted: Record<string, unknown>[] = [];
  private returnSingle = false;
  /** Страница строк: с as — по to включительно. */
  private rangeFrom: number | null = null;
  private rangeTo: number | null = null;
  /** Вернуть ли общее число строк (как Prefer: count=exact). */
  private wantCount = false;

  constructor(table: string) {
    this.table = table;
  }

  select(
    _columns?: string,
    options?: { count?: "exact" | "planned" | "estimated" | (string & {}) },
  ): this {
    // В supabase-js update(...).select(...) — это «обнови и верни строки»,
    // поэтому режим update не сбрасываем.
    if (
      this.mode !== "update" &&
      this.mode !== "insert" &&
      this.mode !== "upsert" &&
      this.mode !== "delete"
    ) {
      this.mode = "select";
    }
    if (options?.count) this.wantCount = true;
    return this;
  }

  update(values: Record<string, unknown>): this {
    this.mode = "update";
    this.values = values;
    return this;
  }

  insert(values: Record<string, unknown> | Record<string, unknown>[]): this {
    this.mode = "insert";
    this.inserted = Array.isArray(values) ? values : [values];
    return this;
  }

  upsert(values: Record<string, unknown> | Record<string, unknown>[]): this {
    this.mode = "upsert";
    this.inserted = Array.isArray(values) ? values : [values];
    return this;
  }

  delete(): this {
    this.mode = "delete";
    return this;
  }

  /**
   * Колонка из STUB_FAIL_ON_COLUMNS → PGRST204, как у PostgREST.
   * Смотрим и в значения обновления, и в записываемые строки.
   */
  private missingColumn(): StubDbError | null {
    for (const column of STUB_FAIL_ON_COLUMNS) {
      const inValues = column in this.values;
      const inRows = this.inserted.some((row) => column in row);
      if (inValues || inRows) {
        return {
          code: "PGRST204",
          message: `Could not find the '${column}' column of '${this.table}' in the schema cache`,
        };
      }
    }
    return null;
  }

  /**
   * NULL в колонке NOT NULL — как отдаёт Postgres: код 23502.
   */
  private notNullError(): StubDbError | null {
    const columns = STUB_NOT_NULL[this.table];
    if (!columns) return null;
    for (const row of this.inserted) {
      for (const column of columns) {
        if (!(column in row)) continue;
        const value = row[column];
        if (value === null || value === undefined) {
          return {
            code: "23502",
            message: `null value in column "${column}" of relation "${this.table}" violates not-null constraint`,
          };
        }
      }
    }
    return null;
  }

  /**
   * Отказ по уникальности client_id — как отдаёт Postgres: код 23505.
   *
   * Индекс частичный (client_id IS NOT NULL), поэтому пустые
   * идентификаторы не конфликтуют.
   */
  private clientIdError(): StubDbError | null {
    const indexName = CLIENT_ID_INDEX[this.table];
    if (!indexName) return null;
    const rows = STUB_DB[this.table]?.rows ?? [];
    for (const row of this.inserted) {
      const client = row.client_id;
      if (client === null || client === undefined || client === "") continue;
      const clash = rows.find(
        (existing) =>
          existing.client_id === client && existing.id !== row.id,
      );
      if (!clash) continue;
      return {
        code: "23505",
        message: `duplicate key value violates unique constraint "${indexName}"`,
        details: `Key (client_id)=(${String(client)}) already exists.`,
      };
    }
    return null;
  }

  private filters: Array<{
    column: string;
    operator: string;
    value: unknown;
  }> = [];

  eq(column: string, value: unknown): this {
    this.filters.push({ column, operator: "eq", value });
    this.predicates.push((row) => row[column] === value);
    return this;
  }

  neq(column: string, value: unknown): this {
    this.filters.push({ column, operator: "neq", value });
    this.predicates.push((row) => row[column] !== value);
    return this;
  }

  in(column: string, values: unknown[]): this {
    this.filters.push({ column, operator: "in", value: values });
    const set = new Set(values);
    this.predicates.push((row) => set.has(row[column]));
    return this;
  }

  ilike(column: string, pattern: string): this {
    const escaped = String(pattern)
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/%/g, ".*")
      .replace(/_/g, ".");
    const re = new RegExp(`^${escaped}$`, "i");
    this.predicates.push((row) => re.test(String(row[column] ?? "")));
    return this;
  }

  limit(_n: number): this {
    return this;
  }

  /**
   * Страница строк — как у PostgREST: с as по to включительно.
   *
   * Ответ всё равно режется по db-max-rows (STUB_MAX_ROWS): сервер
   * уменьшает limit до своего предела, поэтому клиент обязан
   * дочитывать страницы.
   */
  range(from: number, to: number): this {
    this.rangeFrom = Math.max(0, Math.floor(Number(from) || 0));
    this.rangeTo = Math.max(this.rangeFrom, Math.floor(Number(to) || 0));
    return this;
  }

  gte(column: string, value: unknown): this {
    this.predicates.push((row) => String(row[column] ?? "") >= String(value));
    return this;
  }

  lte(column: string, value: unknown): this {
    this.predicates.push((row) => String(row[column] ?? "") <= String(value));
    return this;
  }

  is(column: string, value: unknown): this {
    this.predicates.push((row) => (row[column] ?? null) === (value ?? null));
    return this;
  }

  not(column: string, operator: string, value: unknown): this {
    this.filters.push({ column, operator: `not.${operator}`, value });
    if (operator === "is") {
      this.predicates.push((row) => (row[column] ?? null) !== (value ?? null));
    } else if (operator === "in") {
      // PostgREST: not.in.(a,b,c) — значение приходит списком в скобках.
      const list = String(value)
        .replace(/^\(/, "")
        .replace(/\)$/, "")
        .split(",")
        .map((v) => v.trim().replace(/^"|"$/g, ""))
        .filter(Boolean);
      const set = new Set(list);
      this.predicates.push((row) => !set.has(String(row[column] ?? "")));
    } else {
      this.predicates.push((row) => row[column] !== value);
    }
    return this;
  }

  order(column: string, options?: { ascending?: boolean }): this {
    this.orders.push({ column, ascending: options?.ascending !== false });
    return this;
  }

  single(): this {
    this.returnSingle = true;
    return this;
  }

  maybeSingle(): this {
    this.returnSingle = true;
    return this;
  }

  private matches(): Record<string, unknown>[] {
    const rows = STUB_DB[this.table]?.rows ?? [];
    return rows.filter((row) => this.predicates.every((p) => p(row)));
  }

  private run(): StubResult {
    if (this.mode !== "select") {
      STUB_OPS.push({ op: this.mode, table: this.table });
    }
    if (STUB_MISSING_TABLES.includes(this.table)) {
      return {
        data: null,
        error: {
          code: "PGRST205",
          message: `Could not find the table 'public.${this.table}' in the schema cache`,
        },
      };
    }
    if (this.mode === "insert" || this.mode === "upsert") {
      const missing = this.missingColumn();
      if (missing) return { data: null, error: missing };
      const notNull = this.notNullError();
      if (notNull) return { data: null, error: notNull };
      // Строки «извне»: появляются именно в момент записи — как будто
      // их вставила другая сессия, пока приложение читало таблицу.
      for (const ghost of STUB_GHOST_ROWS) {
        if (ghost.table !== this.table) continue;
        const table = (STUB_DB[ghost.table] ||= { rows: [] });
        if (table.rows.some((r) => r.id === ghost.row.id)) continue;
        table.rows.push({ ...ghost.row });
      }
      if (STUB_FAIL_DUPLICATE_CLIENT_ID.includes(this.table)) {
        return {
          data: null,
          error: {
            code: "23505",
            message: `duplicate key value violates unique constraint "${CLIENT_ID_INDEX[this.table] ?? "idx_client_id"}"`,
            details: "Key (client_id)=(f-1) already exists.",
          },
        };
      }
      const duplicate = this.clientIdError();
      if (duplicate) return { data: null, error: duplicate };
      if (STUB_FAIL_WRITES.includes(this.table)) {
        return {
          data: null,
          error: {
            code: "42501",
            message: `permission denied for table ${this.table}`,
          },
        };
      }
    }
    if (this.mode === "insert") {
      const table = (STUB_DB[this.table] ||= { rows: [] });
      const out: Record<string, unknown>[] = [];
      for (const row of this.inserted) {
        const stored = {
          id: row.id ?? `stub_${table.rows.length + 1}_${Math.random().toString(36).slice(2, 7)}`,
          ...row,
        };
        table.rows.push(stored);
        STUB_INSERTS.push({ table: this.table, values: { ...stored } });
        out.push({ ...stored });
      }
      return { data: this.returnSingle ? out[0] ?? null : out, error: null };
    }
    if (this.mode === "upsert") {
      const table = (STUB_DB[this.table] ||= { rows: [] });
      const pkCols =
        this.table === "settings" || this.table === "doc_counters"
          ? ["key"]
          : this.table === "supplier_prices"
            ? ["counterparty_id", "product_id"]
            : ["id"];
      for (const row of this.inserted) {
        const idx = table.rows.findIndex((existing) =>
          pkCols.every((pk) => existing[pk] === row[pk])
        );
        if (idx >= 0) table.rows[idx] = { ...table.rows[idx], ...row };
        else table.rows.push({ ...row });
      }
      const out = this.inserted.map((row) => ({ ...row }));
      return { data: this.returnSingle ? out[0] ?? null : out, error: null };
    }
    if (this.mode === "delete") {
      const table = STUB_DB[this.table];
      const matched = this.matches();
      STUB_DELETES.push({
        table: this.table,
        filters: this.filters.map((f) => ({ ...f })),
      });
      if (table) {
        table.rows = table.rows.filter((row) => !this.predicates.every((p) => p(row)));
      }
      return { data: matched, error: null };
    }
    if (this.mode === "update") {
      const missing = this.missingColumn();
      if (missing) return { data: null, error: missing };
      const matched = this.matches();
      for (const row of matched) Object.assign(row, this.values);
      STUB_UPDATES.push({
        table: this.table,
        values: { ...this.values },
        filters: {},
      });
      return { data: this.returnSingle ? matched[0] ?? null : matched, error: null };
    }
    const rows = this.matches().map((r) => ({ ...r }));
    for (const { column, ascending } of [...this.orders].reverse()) {
      rows.sort((a, b) => {
        const av = a[column];
        const bv = b[column];
        if (av === bv) return 0;
        const cmp = Number(av) > Number(bv) || String(av) > String(bv) ? 1 : -1;
        return ascending ? cmp : -cmp;
      });
    }
    // Общее число строк под фильтром — как у PostgREST (count=exact).
    // Считается до постраничного среза: клиент сверяется с ним, чтобы
    // понять, что прочитал таблицу целиком.
    const total = rows.length;
    const page =
      this.rangeFrom !== null && this.rangeTo !== null
        ? rows.slice(this.rangeFrom, this.rangeTo + 1)
        : rows;
    // Ограничение числа строк за запрос — как у PostgREST (db-max-rows):
    // сервер уменьшает limit до своего предела, поэтому ответ короче
    // запрошенной страницы — клиенту надо дочитать следующую.
    const limited =
      STUB_MAX_ROWS !== null && page.length > STUB_MAX_ROWS
        ? page.slice(0, STUB_MAX_ROWS)
        : page;
    return {
      data: this.returnSingle ? limited[0] ?? null : limited,
      error: null,
      count: this.wantCount ? total : null,
    };
  }

  then<TResult1 = StubResult, TResult2 = never>(
    onFulfilled?: ((value: StubResult) => TResult1 | PromiseLike<TResult1>) | null,
    onRejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return Promise.resolve(this.run()).then(onFulfilled, onRejected);
  }
}

class StubClient {
  from(table: string): StubQuery {
    return new StubQuery(table);
  }

  async rpc(fnName: string, args?: Record<string, unknown>): Promise<StubResult> {
    if (fnName === "fn_next_counter") {
      const key = String(args?.p_key || "default");
      const table = (STUB_DB.doc_counters ||= { rows: [] });
      const existing = table.rows.find((r) => r.key === key);
      const nextVal = Number(existing?.value || 0) + 1;
      if (existing) existing.value = nextVal;
      else table.rows.push({ key, value: nextVal });
      return { data: nextVal, error: null };
    }
    return { data: null, error: null };
  }
}

const client = new StubClient();

export function getAdminDb(): StubClient {
  return client;
}

export function getPublicDb(): StubClient {
  return client;
}
