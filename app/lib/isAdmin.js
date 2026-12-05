import { prisma } from './prisma';

// Admin-behörighet styrs av kolumnen `role` i databasen – inte av e-postadressen.
// En e-postjämförelse går att kringgå: registreringen verifierar inte att man äger adressen,
// så vem som helst kunde registrera en "admin-adress" (eller test@example.com) och bli admin.
//
// Ge någon admin-behörighet direkt i databasen:
//   UPDATE "User" SET role = 'admin' WHERE email = 'namn@adress.se';
export async function isAdmin(session) {
  const userId = session?.user?.id;
  if (!userId) return false;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true },
  });

  return user?.role === 'admin';
}
