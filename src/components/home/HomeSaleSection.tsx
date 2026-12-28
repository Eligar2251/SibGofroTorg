"use client";

import Link from "next/link";
import Image from "next/image";
import { ArrowRight, Tag, ShoppingCart, Plus, Minus, CalendarDays } from "lucide-react";
import { useCart } from "@/context/CartContext";
import { GlyphIcon } from "@/components/ui/Glyph";
import { EditableQuantityInput } from "@/components/ui/EditableQuantityInput";
import { getProductEffectivePrice, salePeriodLabel } from "@/lib/types";
import { getAvailableStockQty } from "@/lib/stock-availability";
import { toSameOriginMediaUrl } from "@/lib/media";
import { formatProductSize } from "@/lib/product-size";
import { resolveHomeSaleTitle } from "@/lib/site-config";

interface SaleProduct {
  id: string;
  name: string;
  slug: string;
  sku?: string | null;
  price: number | null;
  imageUrl?: string | null;
  inStock?: boolean;
  stockQty?: number | null;
  discountType?: "percent" | "fixed" | null;
  discountValue?: number | null;
  discountRounding?: number | null;
  saleStart?: string | null;
  saleEnd?: string | null;
  dimensionLength?: number | null;
  dimensionWidth?: number | null;
  dimensionHeight?: number | null;
  dimensionUnit?: string | null;
  dimensionValues?: import("@/lib/dimension-profiles").DimensionValue[] | null;
}

function effectivePrice(p: SaleProduct): number | null {
  return getProductEffectivePrice(p as any);
}

/**
 * Секция распродажи на главной — компактные карточки с ценой и остатком.
 * Заголовок редактируется в админке «Настройки» (home_sale_title),
 * по умолчанию — «Распродажа остатков».
 * Показывается перед «Популярными товарами», когда есть товары с флагом распродажи.
 */
export function HomeSaleSection({ products, title }: { products: SaleProduct[]; title?: string }) {
  const { addToCart, updateQty, removeFromCart, openCartDock, cart } = useCart();

  if (products.length === 0) return null;

  function handleAdd(p: SaleProduct) {
    const price = effectivePrice(p);
    const maxStock = getAvailableStockQty(p);
    if (price == null || maxStock <= 0) return;
    addToCart(
      {
        productId: p.id,
        name: p.name,
        sku: p.sku,
        price,
        imageUrl: p.imageUrl,
        maxStock,
      },
      1
    );
  }

  function handleInc(p: SaleProduct, currentQty: number) {
    const price = effectivePrice(p);
    const maxStock = getAvailableStockQty(p);
    if (price == null || maxStock <= 0) return;
    const next = Math.min(currentQty + 1, maxStock);
    if (next === currentQty) return;
    updateQty(p.id, next);
    openCartDock({
      productId: p.id,
      name: p.name,
      imageUrl: p.imageUrl,
      price,
      qty: next,
    });
  }

  function handleDec(p: SaleProduct, currentQty: number) {
    if (currentQty <= 1) {
      removeFromCart(p.id);
      return;
    }
    const price = effectivePrice(p);
    const next = currentQty - 1;
    updateQty(p.id, next);
    if (price != null) {
      openCartDock({
        productId: p.id,
        name: p.name,
        imageUrl: p.imageUrl,
        price,
        qty: next,
      });
    }
  }

  function handleManualQty(p: SaleProduct, requested: number) {
    const price = effectivePrice(p);
    const maxStock = getAvailableStockQty(p);
    if (price == null || requested < 1 || maxStock <= 0) return;
    const next = Math.min(requested, maxStock);
    updateQty(p.id, next);
    openCartDock({
      productId: p.id,
      name: p.name,
      imageUrl: p.imageUrl,
      price,
      qty: next,
    });
  }

  const periodLabel = salePeriodLabel(products);

  return (
    <section className="sale-section" aria-labelledby="sale-section-title">
      <div className="container">
        <div className="sale-head">
          <div className="sale-head__icon"><Tag size={20} /></div>
          <div className="sale-head__main">
            <span className="sale-head__eyebrow">Выгодно · ограниченное количество</span>
            <h2 id="sale-section-title" className="section-title">{resolveHomeSaleTitle(title)}</h2>
            <p>Товары со скидкой, пока они в наличии. Количество ограничено.</p>
            {periodLabel && (
              <span className="sale-head__period">
                <CalendarDays size={13} /> Акция: {periodLabel}
              </span>
            )}
          </div>
          <Link href="/catalog" className="text-link sale-head__all">
            Весь каталог <ArrowRight size={13} />
          </Link>
        </div>

        <div className="sale-grid">
          {products.map((p) => {
            const price = effectivePrice(p);
            const hasDiscount =
              p.price != null &&
              price != null &&
              price < p.price;
            const inCart = cart.find((i) => i.productId === p.id && !i.variantId);
            const maxStock = getAvailableStockQty(p);
            const out = maxStock <= 0;
            // В распродаже размер — главная подсказка о товаре.
            const size = formatProductSize(p, "any");
            const atMax = inCart != null && inCart.quantity >= maxStock;

            return (
              <div key={p.id} className="sale-card">
                <Link href={`/catalog/product/${p.slug}`} className="sale-card__media">
                  {p.imageUrl ? (
                    <Image
                      src={toSameOriginMediaUrl(p.imageUrl)}
                      alt={p.name}
                      fill
                      sizes="(max-width: 640px) 44vw, 180px"
                      style={{ objectFit: "cover" }}
                    />
                  ) : (
                    <span className="sale-card__placeholder"><GlyphIcon value="box" size={28} /></span>
                  )}
                </Link>

                <div className="sale-card__body">
                  <Link href={`/catalog/product/${p.slug}`} className="sale-card__name">
                    {p.name}
                  </Link>

                  {size && (
                    <div className="sale-card__size" title="Размеры (Д×Ш×В)">
                      {size}
                    </div>
                  )}

                  <div className="sale-card__price-row">
                    {price != null ? (
                      <>
                        <span className="sale-card__price">
                          {price.toLocaleString("ru-RU")} ₽
                        </span>
                        {hasDiscount && p.price != null && (
                          <span className="sale-card__old-price">
                            {p.price.toLocaleString("ru-RU")} ₽
                          </span>
                        )}
                        {hasDiscount && p.discountType === "percent" && p.discountValue != null && (
                          <span className="sale-card__discount">−{p.discountValue}%</span>
                        )}
                      </>
                    ) : (
                      <span className="sale-card__price-muted">Цена по запросу</span>
                    )}
                  </div>

                  <div className={`sale-card__stock${out ? " sale-card__stock--out" : ""}`}>
                    {out
                      ? "Под заказ · нет в наличии"
                      : `В наличии: ${maxStock.toLocaleString("ru-RU")} шт.`}
                  </div>

                  {price != null && !out ? (
                    inCart ? (
                      <div className="pcc__stepper sale-card__stepper">
                        <button
                          type="button"
                          className="pcc__stepper-btn"
                          onClick={() => handleDec(p, inCart.quantity)}
                          aria-label="Уменьшить количество"
                        >
                          <Minus size={14} />
                        </button>
                        <EditableQuantityInput
                          value={inCart.quantity}
                          max={p.stockQty ?? null}
                          className="pcc__stepper-input"
                          ariaLabel="Количество"
                          onCommit={(qty) => handleManualQty(p, qty)}
                        />
                        <button
                          type="button"
                          className="pcc__stepper-btn"
                          onClick={() => handleInc(p, inCart.quantity)}
                          disabled={atMax}
                          aria-label="Увеличить количество"
                        >
                          <Plus size={14} />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="sale-card__btn"
                        onClick={() => handleAdd(p)}
                      >
                        <ShoppingCart size={14} />
                        В корзину
                      </button>
                    )
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
