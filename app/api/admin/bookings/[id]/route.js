import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { prisma } from "../../../../lib/prisma";
import { authOptions } from "../../../auth/[...nextauth]/route";
import { isAdmin } from "../../../../lib/isAdmin";
import { sendBookingConfirmationEmail, sendCancellationConfirmationEmail } from "../../../../lib/email";
import { getReceiptUrl, refundBookingPayment } from "../../../../lib/stripe";


export async function PATCH(request, { params }) {
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user?.id) {
      return NextResponse.json(
        { error: "Ej autentiserad" },
        { status: 401 }
      );
    }

    if (!(await isAdmin(session))) {
      return NextResponse.json(
        { error: "Ingen behörighet" },
        { status: 403 }
      );
    }

    // In Next.js 15+, params might be a Promise
    const resolvedParams = await params;
    const { id } = resolvedParams || params;
    const { status } = await request.json();

    if (!['pending', 'confirmed', 'cancelled'].includes(status)) {
      return NextResponse.json(
        { error: "Ogiltig status" },
        { status: 400 }
      );
    }

    const booking = await prisma.booking.findUnique({
      where: { id },
      include: {
        user: {
          select: {
            name: true,
            email: true,
          },
        },
      },
    });

    if (!booking) {
      return NextResponse.json(
        { error: "Bokning hittades inte" },
        { status: 404 }
      );
    }

    if (booking.status === status) {
      return NextResponse.json(booking);
    }

    // En återbetald bokning är avslutad – den kan inte återaktiveras utan ny betalning
    if (booking.paymentStatus === 'refunded') {
      return NextResponse.json(
        { error: "Bokningen är återbetald och kan inte återaktiveras" },
        { status: 400 }
      );
    }

    // Bara betalda bokningar kan bekräftas
    if (status === 'confirmed' && booking.paymentStatus !== 'paid') {
      return NextResponse.json(
        { error: "Bokningen är inte betald än och kan inte bekräftas" },
        { status: 400 }
      );
    }

    const data = { status };
    let refundedAmount = null;

    // Avbokning av en betald bokning: återbetala FÖRST. Misslyckas återbetalningen avbokas inget,
    // så att admin kan försöka igen i stället för att kunden blir av med både tid och pengar.
    if (status === 'cancelled' && booking.paymentStatus === 'paid') {
      if (!booking.stripePaymentIntentId) {
        return NextResponse.json(
          { error: "Betalningen saknar Stripe-referens – återbetala manuellt i Stripe och försök igen" },
          { status: 409 }
        );
      }

      try {
        const refund = await refundBookingPayment(booking);
        refundedAmount = refund.amount / 100; // öre → kronor
      } catch (refundError) {
        console.error(`Refund failed for booking ${booking.id}:`, refundError);
        return NextResponse.json(
          { error: "Återbetalningen misslyckades, bokningen är inte avbokad. Försök igen eller återbetala i Stripe." },
          { status: 502 }
        );
      }

      data.paymentStatus = 'refunded';
    }

    if (status === 'cancelled' && booking.cancellationRequest === 'pending') {
      data.cancellationRequest = 'approved';
    }

    const updatedBooking = await prisma.booking.update({
      where: { id },
      data,
      include: {
        user: {
          select: {
            name: true,
            email: true,
          },
        },
      },
    });

    // När admin bekräftar bokningen, skicka bekräftelse till kunden
    if (status === 'confirmed' && booking.paymentStatus === 'paid') {
      const receiptUrl = await getReceiptUrl(booking.stripePaymentIntentId);

      // Send confirmation email to customer
      try {
        await sendBookingConfirmationEmail(updatedBooking, updatedBooking.user, receiptUrl);
        console.log(`Booking ${booking.id} confirmed by admin - confirmation email sent to customer`);
      } catch (emailError) {
        console.error(`Failed to send confirmation email:`, emailError);
        // Continue even if email fails
      }
    }

    // När admin avbokar bokningen, skicka bekräftelse till kunden
    if (status === 'cancelled') {
      try {
        await sendCancellationConfirmationEmail(updatedBooking, updatedBooking.user, { refundedAmount });
        console.log(`Booking ${booking.id} cancelled by admin - cancellation confirmation email sent to customer`);
      } catch (emailError) {
        console.error(`Failed to send cancellation confirmation email:`, emailError);
        // Continue even if email fails
      }
    }

    return NextResponse.json(updatedBooking);
  } catch (error) {
    console.error("Error updating booking:", error);
    return NextResponse.json(
      { error: "Kunde inte uppdatera bokning" },
      { status: 500 }
    );
  }
}

export async function DELETE(request, { params }) {
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user?.id) {
      return NextResponse.json(
        { error: "Ej autentiserad" },
        { status: 401 }
      );
    }

    if (!(await isAdmin(session))) {
      return NextResponse.json(
        { error: "Ingen behörighet" },
        { status: 403 }
      );
    }

    // In Next.js 15+, params might be a Promise
    const resolvedParams = await params;
    const { id } = resolvedParams || params;

    const booking = await prisma.booking.findUnique({ where: { id } });
    if (!booking) {
      return NextResponse.json({ error: "Bokning hittades inte" }, { status: 404 });
    }

    // En betald bokning får inte bara försvinna – då finns ingen spårning av pengarna.
    // Den måste avbokas först (vilket återbetalar kunden).
    if (booking.paymentStatus === 'paid') {
      return NextResponse.json(
        { error: "Bokningen är betald. Avboka den först så att kunden får pengarna tillbaka." },
        { status: 400 }
      );
    }

    await prisma.booking.delete({
      where: { id },
    });

    return NextResponse.json({ message: "Bokning raderad" });
  } catch (error) {
    console.error("Error deleting booking:", error);
    return NextResponse.json(
      { error: "Kunde inte radera bokning" },
      { status: 500 }
    );
  }
}

