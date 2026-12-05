import Stripe from 'stripe';

export const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, {
  apiVersion: '2024-12-18.acacia',
});

// Sedan API-version 2022-11-15 finns inte längre `paymentIntent.charges`.
// Laddningen ligger i `latest_charge`, som måste expanderas för att få hela objektet.
export async function getLatestCharge(paymentIntentId) {
  if (!paymentIntentId) return null;
  const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId, {
    expand: ['latest_charge'],
  });
  const charge = paymentIntent.latest_charge;
  return charge && typeof charge === 'object' ? charge : null;
}

// Återbetalar hela beloppet. Idempotency-nyckeln gör att ett nytt försök (dubbelklick, nätverksfel)
// aldrig kan återbetala två gånger – Stripe returnerar då samma återbetalning igen.
export async function refundBookingPayment(booking) {
  return stripe.refunds.create(
    {
      payment_intent: booking.stripePaymentIntentId,
      reason: 'requested_by_customer',
      metadata: { bookingId: booking.id },
    },
    { idempotencyKey: `refund-booking-${booking.id}` }
  );
}

export async function getReceiptUrl(paymentIntentId) {
  try {
    const charge = await getLatestCharge(paymentIntentId);
    return charge?.receipt_url ?? null;
  } catch (error) {
    console.error('Error fetching receipt URL:', error);
    return null;
  }
}
