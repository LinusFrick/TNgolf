// Gemensamma bokningsregler – används av både bokning, tillgänglighet och betalning,
// så att priser, tider och "vad räknas som upptaget" bara finns på ett ställe.

export const SERVICES = {
  golftraning: { name: 'Golfträning', price: 1079 },
  'mental-traning': { name: 'Mental träning (Golf & Mind)', price: 1079 },
  'gruppträning': { name: 'Gruppträning', price: 1079 },
};

export const TIME_SLOTS = [
  '10:00', '10:30', '10:45', '11:00', '11:30', '11:45',
  '12:00', '12:30', '13:00', '13:30', '14:00', '14:30',
  '15:00', '15:30', '16:00', '16:30', '17:00', '17:30', '18:00',
];

// Hur länge en obetald bokning reserverar tiden medan kunden betalar.
export const PAYMENT_HOLD_MINUTES = 45;

// Stripe-sessionens livslängd. Stripe kräver minst 30 minuter.
// Måste vara kortare än PAYMENT_HOLD_MINUTES, annars kan någon betala för en bokning som redan städats bort.
export const CHECKOUT_EXPIRY_MINUTES = 31;

// En ny betalsession får bara skapas så länge den hinner gå ut innan reservationen släpps.
export const CHECKOUT_CREATE_WINDOW_MINUTES = PAYMENT_HOLD_MINUTES - CHECKOUT_EXPIRY_MINUTES - 1;

const minutesAgo = (minutes, now = new Date()) => new Date(now.getTime() - minutes * 60 * 1000);

// Prisma-villkor för bokningar som gör att tiden är upptagen:
// bekräftade, betalda eller pågående betalningar – men aldrig avbokade.
export function blockingBookingWhere(now = new Date()) {
  return {
    status: { not: 'cancelled' },
    OR: [
      { status: 'confirmed' },
      { paymentStatus: 'paid' },
      { paymentStatus: 'pending', createdAt: { gt: minutesAgo(PAYMENT_HOLD_MINUTES, now) } },
    ],
  };
}

// Obetalda bokningar vars reservation har gått ut (och vars Stripe-session därmed också har gått ut).
export function expiredPendingWhere(now = new Date()) {
  return {
    status: 'pending',
    paymentStatus: 'pending',
    createdAt: { lt: minutesAgo(PAYMENT_HOLD_MINUTES, now) },
  };
}

export function canCreateCheckout(booking, now = new Date()) {
  return booking.createdAt > minutesAgo(CHECKOUT_CREATE_WINDOW_MINUTES, now);
}
