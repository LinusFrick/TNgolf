import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "../../auth/[...nextauth]/route";
import { prisma } from "../../../lib/prisma";
import { stripe } from "../../../lib/stripe";
import { markBookingPaid } from "../../../lib/payments";

// Reserv för webhooken: kunden kommer tillbaka från Stripe och vi kontrollerar betalningen direkt.
export async function POST(request) {
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user?.id) {
      return NextResponse.json(
        { error: "Ej autentiserad" },
        { status: 401 }
      );
    }

    const { bookingId, sessionId } = await request.json();

    if (!bookingId || !sessionId) {
      return NextResponse.json(
        { error: "Boknings-ID och session-ID krävs" },
        { status: 400 }
      );
    }

    const booking = await prisma.booking.findUnique({
      where: { id: bookingId },
    });

    // Sessionen måste vara just den som skapades för den här bokningen. Annars kunde man
    // återanvända en betald session från en tidigare bokning och få nya bokningar gratis.
    if (!booking || booking.userId !== session.user.id || booking.stripeSessionId !== sessionId) {
      return NextResponse.json(
        { error: "Bokning hittades inte" },
        { status: 404 }
      );
    }

    const stripeSession = await stripe.checkout.sessions.retrieve(sessionId);

    if (stripeSession.metadata?.bookingId !== booking.id) {
      return NextResponse.json({ error: "Bokning hittades inte" }, { status: 404 });
    }

    if (stripeSession.payment_status === 'paid') {
      await markBookingPaid(stripeSession);
      return NextResponse.json({
        success: true,
        message: "Betalning mottagen, väntar på admin-bekräftelse",
        paymentStatus: "paid",
      });
    }

    return NextResponse.json({
      success: true,
      paymentStatus: stripeSession.payment_status,
      bookingStatus: booking.status,
    });
  } catch (error) {
    console.error("Error checking payment status:", error);
    return NextResponse.json(
      { error: "Kunde inte kontrollera betalningsstatus" },
      { status: 500 }
    );
  }
}
