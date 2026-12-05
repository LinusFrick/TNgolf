import { NextResponse } from "next/server";
import { prisma } from "../../../lib/prisma";
import { stripe } from "../../../lib/stripe";
import { markBookingPaid } from "../../../lib/payments";

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request) {
  try {
    const body = await request.text();
    const signature = request.headers.get("stripe-signature");

    if (!signature) {
      return NextResponse.json(
        { error: "No signature" },
        { status: 400 }
      );
    }

    let event;

    try {
      event = stripe.webhooks.constructEvent(
        body,
        signature,
        process.env.STRIPE_WEBHOOK_SECRET
      );
    } catch (err) {
      console.error("Webhook signature verification failed:", err.message);
      return NextResponse.json(
        { error: `Webhook Error: ${err.message}` },
        { status: 400 }
      );
    }

    const session = event.data.object;

    if (event.type === "checkout.session.completed" && session.payment_status === "paid") {
      const result = await markBookingPaid(session);

      if (result === 'not_found') {
        // Ska inte kunna hända längre (sessionen går ut före reservationen), men om det ändå gör det
        // har kunden betalat utan bokning – det måste hanteras manuellt (återbetalning i Stripe).
        console.error(
          `PAID WITHOUT BOOKING: Stripe session ${session.id}, payment_intent ${session.payment_intent}, ` +
          `bookingId ${session.metadata?.bookingId}. Återbetala manuellt i Stripe.`
        );
      }
    } else if (event.type === "checkout.session.async_payment_failed") {
      await prisma.booking.updateMany({
        where: { stripeSessionId: session.id, paymentStatus: { not: 'paid' } },
        data: { paymentStatus: "failed" },
      });
    } else if (event.type === "checkout.session.expired") {
      // Kunden betalade aldrig – släpp tiden direkt i stället för att vänta på städningen
      await prisma.booking.deleteMany({
        where: { stripeSessionId: session.id, paymentStatus: 'pending', status: 'pending' },
      });
    }

    return NextResponse.json({ received: true });
  } catch (error) {
    console.error("Error processing webhook:", error);
    return NextResponse.json(
      { error: "Webhook processing failed" },
      { status: 500 }
    );
  }
}
