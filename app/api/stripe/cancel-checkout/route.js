import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "../../auth/[...nextauth]/route";
import { prisma } from "../../../lib/prisma";
import { stripe } from "../../../lib/stripe";

// Kunden avbröt betalningen: avsluta Stripe-sessionen och släpp tiden direkt,
// så att den (eller någon annan) kan boka den igen utan att vänta på att reservationen går ut.
export async function POST(request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Ej autentiserad" }, { status: 401 });
    }

    const { bookingId } = await request.json();
    if (!bookingId) {
      return NextResponse.json({ error: "Boknings-ID krävs" }, { status: 400 });
    }

    const booking = await prisma.booking.findUnique({ where: { id: bookingId } });
    if (!booking || booking.userId !== session.user.id) {
      return NextResponse.json({ error: "Bokning hittades inte" }, { status: 404 });
    }

    if (booking.paymentStatus !== 'pending' || booking.status !== 'pending') {
      return NextResponse.json({ released: false });
    }

    if (booking.stripeSessionId) {
      const stripeSession = await stripe.checkout.sessions.retrieve(booking.stripeSessionId);
      if (stripeSession.status === 'complete') {
        // Betalningen hann gå igenom – rör inte bokningen
        return NextResponse.json({ released: false });
      }
      if (stripeSession.status === 'open') {
        // Efter detta kan sessionen inte längre betalas
        await stripe.checkout.sessions.expire(booking.stripeSessionId);
      }
    }

    const { count } = await prisma.booking.deleteMany({
      where: { id: booking.id, paymentStatus: 'pending', status: 'pending' },
    });

    return NextResponse.json({ released: count === 1 });
  } catch (error) {
    console.error("Error cancelling checkout:", error);
    return NextResponse.json({ error: "Kunde inte avbryta betalningen" }, { status: 500 });
  }
}
