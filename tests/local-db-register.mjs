// Регистрация хуков для тестов в режиме локальной JSON-БД
// (см. stubs/local-db-hooks.mjs и tests/ts-resolver-hooks.mjs).
import { register } from "node:module";
import { pathToFileURL } from "node:url";

const opts = { parentURL: pathToFileURL("./tests/").href };
register("./ts-resolver-hooks.mjs", opts);
register("./stubs/local-db-hooks.mjs", opts);
