// src/app/[adminPath]/mass-discounts/page.tsx
import { notFound } from "next/navigation";
import { getCategories, getProducts } from "@/lib/supabase-queries";
import { MassDiscountsClient } from "@/components/admin/MassDiscountsClient";
import { ADMIN_PATH } from "@/lib/admin-path";

export const dynamic = "force-dynamic";

export default async function AdminMassDiscountsPage({
  params,
}: {
  params: Promise<{ adminPath: string }>;
}) {
  const { adminPath } = await params;
  if (adminPath !== ADMIN_PATH) notFound();

  const [categories, products] = await Promise.all([
    getCategories(),
    getProducts({}),
  ]);

  const serializedProducts = products.map((p) => ({
    id: p.id,
    name: p.name,
    price: p.price,
    categoryId: p.categoryId ?? null,
    isSale: Boolean(p.isSale),
    discountType: p.discountType ?? null,
    discountValue: p.discountValue ?? null,
    saleStart: p.saleStart ?? null,
    saleEnd: p.saleEnd ?? null,
  }));

  const saleCount = serializedProducts.filter((p) => p.isSale).length;

  return (
    <div>
      <div className="admin-page-head">
        <div>
          <h1 className="admin-h1">Массовые скидки</h1>
          <p className="admin-sub">
            Процентная скидка на всю категорию или на выбранные коробки —
            с округлением цены и датами акции. Товары появятся в распродаже
            на главной странице в пределах периода акции.
          </p>
          <p className="admin-sub">
            Сейчас в распродаже:{" "}
            <strong style={{ color: "var(--adm-navy)" }}>{saleCount}</strong>
          </p>
        </div>
      </div>

      <MassDiscountsClient
        categories={categories.map((c) => ({ id: c.id, name: c.name }))}
        products={serializedProducts}
      />
    </div>
  );
}
