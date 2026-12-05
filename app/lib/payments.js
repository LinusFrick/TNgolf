import { prisma } from './prisma';
import { getReceiptUrl } from './stripe';
import { sendNewBookingNotificationEmail } from './email';

// Markerar bokningen som hör till en betald Stripe Checkout-session som betald.
// Anropas både av webhooken och av /api/stripe/check-payment (när kunden kommer tillbaka) –
// övergången sker atomiskt, så admin-mejlet skickas bara en gång även om båda hinner köra.
//
// Returnerar 'updated' | 'already_paid' | 'not_found'.
export async function markBookingPaid(stripeSession) {
  const booking = await prisma.booking.findFirst({
    where: { stripeSessionId: stripeSession.id },
    include: { user: true },
  });

  if (!booking) return 'not_found';

  const { count } = await prisma.booking.updateMany({
    where: { id: booking.id, paymentStatus: { not: 'paid' } },
    data: {
      paymentStatus: 'paid',
      // Status förblir "pending" – admin bekräftar bokningen
      stripePaymentIntentId: stripeSession.payment_intent,
    },
  });

  if (count === 0) return 'already_paid';

  const receiptUrl = await getReceiptUrl(stripeSession.payment_intent);
  try {
    await sendNewBookingNotificationEmail(booking, booking.user, receiptUrl);
  } catch (error) {
    // Betalningen är registrerad även om mejlet misslyckas
    console.error(`Failed to send admin notification for booking ${booking.id}:`, error);
  }

  return 'updated';
}
