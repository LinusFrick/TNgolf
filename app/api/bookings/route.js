import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { Prisma } from "@prisma/client";
import { authOptions } from "../auth/[...nextauth]/route";
import { prisma } from "../../lib/prisma";
import { SERVICES, TIME_SLOTS, blockingBookingWhere, expiredPendingWhere } from "../../lib/bookings";

export async function GET(request) {
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user?.id) {
      return NextResponse.json(
        { error: "Ej autentiserad" },
        { status: 401 }
      );
    }

    const bookings = await prisma.booking.findMany({
      where: {
        userId: session.user.id,
      },
      orderBy: {
        date: 'asc',
      },
    });

    return NextResponse.json(bookings);
  } catch (error) {
    console.error("Error fetching bookings:", error);
    return NextResponse.json(
      { error: "Kunde inte hämta bokningar" },
      { status: 500 }
    );
  }
}

const SLOT_TAKEN = "Denna tid är redan bokad";

export async function POST(request) {
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user?.id) {
      return NextResponse.json(
        { error: "Ej autentiserad" },
        { status: 401 }
      );
    }

    const { serviceType, date, time, notes, paymentMethod } = await request.json();

    if (!serviceType || !date || !time) {
      return NextResponse.json(
        { error: "Tjänst, datum och tid krävs" },
        { status: 400 }
      );
    }

    const service = SERVICES[serviceType];
    if (!service) {
      return NextResponse.json({ error: "Ogiltig tjänst" }, { status: 400 });
    }

    if (!TIME_SLOTS.includes(time)) {
      return NextResponse.json({ error: "Ogiltig tid" }, { status: 400 });
    }

    // Kortbetalning via Stripe är det enda betalsättet – en bokning utan betalning ska inte kunna skapas
    if (paymentMethod !== 'stripe') {
      return NextResponse.json({ error: "Ogiltigt betalsätt" }, { status: 400 });
    }

    // Parse date correctly to avoid timezone issues
    // date is in format "YYYY-MM-DD"
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return NextResponse.json({ error: "Ogiltigt datum" }, { status: 400 });
    }
    const [year, month, day] = date.split('-').map(Number);
    const bookingDate = new Date(year, month - 1, day, 0, 0, 0, 0); // month is 0-indexed

    // Validate date - no bookings on Sundays (day 0)
    if (bookingDate.getDay() === 0) {
      return NextResponse.json(
        { error: "Bokningar är inte tillåtna på söndagar" },
        { status: 400 }
      );
    }

    // Validate that date is not in the past
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (bookingDate < today) {
      return NextResponse.json(
        { error: "Du kan inte boka ett datum som redan har passerat" },
        { status: 400 }
      );
    }

    // Städa bort obetalda bokningar vars reservation har gått ut. Deras Stripe-session har då
    // också gått ut (se CHECKOUT_EXPIRY_MINUTES), så ingen kan längre betala för dem.
    await prisma.booking.deleteMany({ where: expiredPendingWhere() });

    // Kontrollera och skapa i samma serialiserbara transaktion: om två personer bokar samma tid
    // samtidigt avbryter Postgres den ena i stället för att släppa igenom båda.
    let booking;
    try {
      booking = await prisma.$transaction(
        async (tx) => {
          const [existingBooking, blockedSlot] = await Promise.all([
            tx.booking.findFirst({
              where: { date: bookingDate, time, ...blockingBookingWhere() },
              select: { id: true },
            }),
            tx.blockedSlot.findFirst({
              where: { date: bookingDate, time },
              select: { id: true },
            }),
          ]);

          if (existingBooking || blockedSlot) return null;

          return tx.booking.create({
            data: {
              userId: session.user.id,
              serviceType,
              date: bookingDate,
              time,
              notes: notes || null,
              paymentMethod: 'stripe',
              paymentStatus: 'pending',
              amount: service.price,
              status: 'pending',
            },
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
      );
    } catch (error) {
      // P2034 = transaktionen krockade med en samtidig bokning
      if (error?.code === 'P2034') {
        return NextResponse.json({ error: SLOT_TAKEN }, { status: 409 });
      }
      throw error;
    }

    if (!booking) {
      return NextResponse.json({ error: SLOT_TAKEN }, { status: 409 });
    }

    return NextResponse.json({ ...booking, requiresPayment: true }, { status: 201 });
  } catch (error) {
    console.error("Error creating booking:", error);
    return NextResponse.json(
      { error: "Kunde inte skapa bokning" },
      { status: 500 }
    );
  }
}
