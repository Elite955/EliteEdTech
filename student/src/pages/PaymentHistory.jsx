import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, apiUrl } from '../api/client'
import StatusBadge from '../components/StatusBadge'

export default function PaymentHistory() {
  const [payments, setPayments] = useState(null)
  const [err, setErr] = useState('')
  const [downloading, setDownloading] = useState('')
  const [retry, setRetry] = useState(0)

  async function downloadReceipt(payment) {
    setDownloading(payment.id)
    setErr('')
    try {
      const res = await fetch(apiUrl(`/payments/${payment.id}/receipt`), { credentials: 'include' })
      if (!res.ok) {
        const body = await res.json().catch(() => null)
        throw new Error(body?.error || `Receipt download failed (${res.status})`)
      }
      const url = URL.createObjectURL(await res.blob())
      const link = document.createElement('a')
      link.href = url
      link.download = `ELITE-receipt-${payment.id.slice(0, 8)}.pdf`
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 0)
    } catch (e) {
      setErr(e.message)
    } finally {
      setDownloading('')
    }
  }

  useEffect(() => {
    setErr('')
    api
      .get('/payments/mine')
      .then((res) => {
        setPayments(res.payments || [])
        setErr('')
      })
      .catch((e) => setErr(e.message))
  }, [retry])

  return (
    <div>
      <h1>Payment history</h1>
      <p className="page-sub">Every Razorpay transaction for your bookings, with receipts.</p>

      {err && payments !== null && <div className="alert error" role="alert">{err}</div>}

      {payments === null ? (
        err ? (
          <div className="card empty data-error" role="alert">
            <strong>We couldn’t load your payments.</strong>
            <p>{err}</p>
            <button type="button" className="btn small ghost" onClick={() => setRetry((value) => value + 1)}>
              Try again
            </button>
          </div>
        ) : (
          <div className="loading" role="status">Loading payments…</div>
        )
      ) : payments.length === 0 ? (
        <div className="card empty data-empty">
          <strong>No payments yet</strong>
          <p>Payments for approved classes will show here with downloadable receipts.</p>
          <Link className="btn small" to="/bookings">View bookings →</Link>
        </div>
      ) : (
        <div className="payment-history-table-wrap" role="region" aria-label="Payment history" tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Booking</th>
                <th>Amount</th>
                <th>Status</th>
                <th>Payment ID</th>
                <th>Order ID</th>
                <th>Receipt</th>
              </tr>
            </thead>
            <tbody>
              {payments.map((p, i) => (
                <tr key={p.provider_transaction_id || i}>
                  <td>{p.created_at ? new Date(p.created_at).toLocaleString() : '—'}</td>
                  <td>#{p.booking_id}</td>
                  <td>₹{p.amount}</td>
                  <td>
                    <StatusBadge status={p.status} />
                  </td>
                  <td style={{ fontSize: 12 }}>{p.provider_transaction_id || '—'}</td>
                  <td style={{ fontSize: 12 }}>{p.provider_order_id || '—'}</td>
                  <td>
                    <button
                      type="button"
                      className="btn"
                      disabled={downloading === p.id}
                      onClick={() => downloadReceipt(p)}
                    >
                      {downloading === p.id ? 'Preparing…' : 'Download PDF'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
