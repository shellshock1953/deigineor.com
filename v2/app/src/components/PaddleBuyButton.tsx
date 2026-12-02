'use client'

import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import Script from 'next/script'

import type { PaddleConfig } from '../lib/paddle'
import { useFlags } from './FeatureGate'

export type PricePreviewResult = {
  data?: {
    details?: {
      lineItems?: Array<{
        formattedTotals?: { total?: string }
      }>
    }
  }
}

export type PaddlePricePreview = {
  total: string
  originalTotal?: string
}

export type PaddleGlobal = {
  Initialized?: boolean
  Environment: { set: (env: string) => void }
  Initialize: (opts: {
    token: string
    eventCallback?: (e: { name?: string; data?: { transaction_id?: string } }) => void
  }) => void
  Checkout: { open: (opts: object) => void }
  PricePreview: (opts: {
    items: Array<{ priceId: string; quantity: number }>
    discountId?: string
  }) => Promise<PricePreviewResult>
}

const paddle = () => (window as unknown as { Paddle?: PaddleGlobal }).Paddle

export async function fetchPaddlePricePreview(
  p: Pick<PaddleGlobal, 'PricePreview'>,
  priceId: string,
  discountId?: string | null,
): Promise<PaddlePricePreview | null> {
  const [preview, origPreview] = await Promise.all([
    p.PricePreview({
      items: [{ priceId, quantity: 1 }],
      ...(discountId && { discountId }),
    }),
    discountId ? p.PricePreview({ items: [{ priceId, quantity: 1 }] }) : Promise.resolve(null),
  ])
  const total = preview.data?.details?.lineItems?.[0]?.formattedTotals?.total
  if (!total) return null
  const originalTotal = origPreview?.data?.details?.lineItems?.[0]?.formattedTotals?.total
  return { total, ...(originalTotal && { originalTotal }) }
}

function usePaddlePricePreview({
  priceId,
  sandboxPriceId,
  discountId,
  enabled,
}: {
  priceId: string
  sandboxPriceId?: string | null
  discountId?: string | null
  enabled: boolean
}): PaddlePricePreview | null {
  const f = useFlags()
  const [preview, setPreview] = useState<PaddlePricePreview | null>(null)
  const activeId = f?.paddle && sandboxPriceId ? sandboxPriceId : priceId

  useEffect(() => {
    if (!enabled || !f) return
    let cancelled = false

    const load = () => {
      const p = paddle()
      if (!p?.Initialized || !p.PricePreview) return
      fetchPaddlePricePreview(p, activeId, discountId)
        .then((res) => {
          if (!cancelled && res) setPreview(res)
        })
        .catch(() => {
          // Keep SSR base-currency fallback on network/API failure.
        })
    }

    load()
    window.addEventListener('paddle:ready', load)
    return () => {
      cancelled = true
      window.removeEventListener('paddle:ready', load)
    }
  }, [enabled, f, activeId, discountId])

  return preview
}

/** Loads Paddle.js v2 and initializes it; also opens a checkout for `?_ptxn=` links. */
export function PaddleScript({ env, token }: PaddleConfig) {
  return (
    <Script
      src="https://cdn.paddle.com/paddle/v2/paddle.js"
      strategy="afterInteractive"
      onReady={() => {
        const p = paddle()
        if (!p) return
        if (!p.Initialized) {
          if (env === 'sandbox') p.Environment.set('sandbox')
          p.Initialize({
            token,
            // Overlay or payment link: land on the page that shows the issued licence.
            eventCallback: (e) => {
              const id = e.data?.transaction_id
              if (e.name === 'checkout.completed' && id) {
                const url = new URL('/thanks', window.location.origin)
                url.searchParams.set('txn', id)
                window.location.href = url.href
              }
            },
          })
        }
        window.dispatchEvent(new Event('paddle:ready'))
      }}
    />
  )
}

export function LocalizedPrice({
  priceId,
  sandboxPriceId,
  discountId,
  enabled = true,
  strikeStyle,
  children,
}: {
  priceId: string
  sandboxPriceId?: string | null
  discountId?: string | null
  enabled?: boolean
  strikeStyle?: CSSProperties
  children: ReactNode
}) {
  const preview = usePaddlePricePreview({ priceId, sandboxPriceId, discountId, enabled })
  if (!preview) return <>{children}</>
  return (
    <>
      {preview.originalTotal && (
        <>
          <s style={strikeStyle}>{preview.originalTotal}</s>{' '}
        </>
      )}
      {preview.total}
    </>
  )
}

export default function PaddleBuyButton({
  config,
  priceId,
  sandboxPriceId,
  discountId,
  discountPercent,
  slug,
  label,
}: {
  config: PaddleConfig
  priceId: string
  sandboxPriceId?: string | null
  discountId?: string | null
  discountPercent?: number | null
  slug: string
  label: string
}) {
  const f = useFlags()
  const preview = usePaddlePricePreview({
    priceId,
    sandboxPriceId,
    discountId,
    enabled: Boolean(f && !f.flags.includes('deigineor.sales-paused')),
  })
  // Hidden until flags are known (no flash of a button during a pause); a failed /api/flags counts as no flags.
  if (!f || f.flags.includes('deigineor.sales-paused')) return null
  // Testers on a production site buy in the Paddle sandbox, if this library has a sandbox price.
  const sandbox = f.paddle && sandboxPriceId ? f.paddle : null
  const buttonLabel = preview
    ? `Buy — ${preview.total}${discountPercent != null ? ` (−${discountPercent}%)` : ''}`
    : label
  return (
    <>
      <PaddleScript {...(sandbox ?? config)} />
      <button
        type="button"
        className="btn btn--primary"
        data-track="library_get"
        data-library={slug}
        data-action="buy"
        onClick={() =>
          paddle()?.Checkout.open({
            items: [{ priceId: sandbox ? sandboxPriceId : priceId, quantity: 1 }],
            ...(discountId && { discountId }),
            settings: {
              displayMode: 'overlay',
            },
            ...(sandbox && { customData: { tester: sandbox.proof } }),
          })
        }
      >
        {buttonLabel}
      </button>
    </>
  )
}
