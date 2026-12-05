import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { prisma } from "../../../lib/prisma";
import { authOptions } from "../../auth/[...nextauth]/route";
import { getLatestCharge } from "../../../lib/stripe";

export async function GET(request, { params }) {
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user?.id) {
      return NextResponse.json(
        { error: "Ej autentiserad" },
        { status: 401 }
      );
    }

    // In Next.js 15+, params might be a Promise
    const resolvedParams = await params;
    const { bookingId } = resolvedParams || params;

    if (!bookingId) {
      return NextResponse.json(
        { error: "Boknings-ID krävs" },
        { status: 400 }
      );
    }

    // Fetch booking with user
    const booking = await prisma.booking.findUnique({
      where: { id: bookingId },
      include: { user: true },
    });

    if (!booking) {
      return NextResponse.json(
        { error: "Bokning hittades inte" },
        { status: 404 }
      );
    }

    // Verify user owns the booking
    if (booking.userId !== session.user.id) {
      return NextResponse.json(
        { error: "Du har inte behörighet att visa detta kvitto" },
        { status: 403 }
      );
    }

    // Fetch receipt data from Stripe
    let receiptData = null;
    if (booking.stripePaymentIntentId) {
      try {
        const charge = await getLatestCharge(booking.stripePaymentIntentId);

        if (charge) {
          receiptData = {
            paymentIntentId: booking.stripePaymentIntentId,
            chargeId: charge.id,
            paymentDate: new Date(charge.created * 1000).toLocaleDateString('sv-SE', {
              year: 'numeric',
              month: 'long',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            }),
            paymentMethod: charge.payment_method_details?.card?.brand 
              ? `${charge.payment_method_details.card.brand.toUpperCase()} •••• ${charge.payment_method_details.card.last4}`
              : 'Kort',
            receiptUrl: charge.receipt_url,
          };
        }
      } catch (stripeError) {
        console.error('Error fetching Stripe receipt data:', stripeError);
        // Continue without Stripe data
      }
    }

        return NextResponse.json({
          booking: {
            id: booking.id,
            serviceType: booking.serviceType,
            date: booking.date,
            time: booking.time,
            notes: booking.notes,
            status: booking.status,
            paymentStatus: booking.paymentStatus,
            amount: booking.amount,
            cancellationRequest: booking.cancellationRequest,
            cancellationRequestedAt: booking.cancellationRequestedAt,
            createdAt: booking.createdAt,
          },
          receiptData,
        });
  } catch (error) {
    console.error("Error fetching receipt:", error);
    return NextResponse.json(
      { error: "Kunde inte hämta kvitto" },
      { status: 500 }
    );
  }
}

