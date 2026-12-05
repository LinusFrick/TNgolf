import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "../../auth/[...nextauth]/route";
import { prisma } from "../../../lib/prisma";
import { stripe } from "../../../lib/stripe";
import { SERVICES, CHECKOUT_EXPIRY_MINUTES, canCreateCheckout } from "../../../lib/bookings";

export async function POST(request) {
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user?.id) {
      return NextResponse.json(
        { error: "Ej autentiserad" },
        { status: 401 }
      );
    }

    const { bookingId } = await request.json();

    if (!bookingId) {
      return NextResponse.json(
        { error: "Boknings-ID krävs" },
        { status: 400 }
      );
    }

    // Fetch booking
    const booking = await prisma.booking.findUnique({
      where: { id: bookingId },
      include: { user: true },
    });

    if (!booking || booking.userId !== session.user.id) {
      return NextResponse.json(
        { error: "Bokning hittades inte" },
        { status: 404 }
      );
    }

    if (booking.paymentStatus === 'paid') {
      return NextResponse.json(
        { error: "Bokningen är redan betald" },
        { status: 400 }
      );
    }

    if (booking.status === 'cancelled') {
      return NextResponse.json({ error: "Bokningen är avbokad" }, { status: 400 });
    }

    // Betalsessionen måste hinna gå ut innan reservationen släpps – annars kan kunden
    // betala för en tid som någon annan redan har fått boka.
    if (!canCreateCheckout(booking)) {
      return NextResponse.json(
        { error: "Reservationen har gått ut. Välj tiden igen för att boka." },
        { status: 410 }
      );
    }

    const service = SERVICES[booking.serviceType];
    if (!service) {
      return NextResponse.json(
        { error: "Ogiltig tjänsttyp" },
        { status: 400 }
      );
    }

    const amount = service.price;
    const dateStr = new Date(booking.date).toLocaleDateString('sv-SE');

    // Get base URL from environment or request headers
    const baseUrl = process.env.NEXT_PUBLIC_APP_URL ||
                    process.env.NEXTAUTH_URL ||
                    (request.headers.get('origin') || request.headers.get('host')
                      ? `${request.headers.get('x-forwarded-proto') || 'https'}://${request.headers.get('host')}`
                      : 'http://localhost:3000');

    // Create Stripe Checkout Session
    const checkoutSession = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      line_items: [
        {
          price_data: {
            currency: 'sek',
            product_data: {
              name: service.name,
              description: `${service.name} - ${dateStr} ${booking.time}`,
            },
            unit_amount: amount * 100, // Stripe använder öre (cents)
          },
          quantity: 1,
        },
      ],
      mode: 'payment',
      // Sessionen går ut innan bokningens reservation gör det (Stripe default är 24 h)
      expires_at: Math.floor(Date.now() / 1000) + CHECKOUT_EXPIRY_MINUTES * 60,
      success_url: `${baseUrl}/boka?booking=${bookingId}&payment=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${baseUrl}/boka?booking=${bookingId}&payment=cancelled`,
      customer_email: booking.user.email,
      metadata: {
        bookingId: booking.id,
        userId: booking.userId,
        serviceType: booking.serviceType,
      },
    });

    // Update booking with Stripe session ID
    await prisma.booking.update({
      where: { id: bookingId },
      data: {
        stripeSessionId: checkoutSession.id,
        paymentStatus: 'pending',
        amount: amount,
      },
    });

    return NextResponse.json({
      sessionId: checkoutSession.id,
      url: checkoutSession.url,
    });
  } catch (error) {
    console.error("Error creating Stripe checkout:", error);
    return NextResponse.json(
      { error: "Kunde inte skapa betalning" },
      { status: 500 }
    );
  }
}
