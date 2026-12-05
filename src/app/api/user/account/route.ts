import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { deleteFromR2 } from "@/lib/r2";

/**
 * DELETE /api/user/account: the signed-in user deletes their own account.
 *
 * Required by App Store guideline 5.1.1(v) and Google Play: deletion must be
 * something the user starts from inside the app, not an email to support.
 *
 * What happens matches /delete-account and the privacy policy:
 * - Sign-in goes: sessions, credentials (password) and push tokens are deleted,
 *   so the account can never be signed into again.
 * - Personal data goes: name, email, username, phone, addresses, tax numbers and
 *   documents, profile picture, bird photos and notes, notifications.
 * - Financial records and published results stay, because tax law and the
 *   events' official results need them, but the user and breeder rows they
 *   point at are anonymised so they no longer identify anybody.
 *
 * The rows are anonymised rather than removed because payments, entries, bets
 * and results reference them; deleting would either fail on those keys or take
 * other people's race history with it.
 */
export async function DELETE(req: NextRequest) {
  try {
    const session = await auth.api.getSession({ headers: req.headers });
    if (!session?.user) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }
    const userId = session.user.id;

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, imageKey: true, ssnDocKey: true, taxDocKey: true },
    });
    if (!user) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    // Never leave the platform without anybody able to run it.
    if (user.role === "SUPERADMIN") {
      const others = await prisma.user.count({
        where: { role: "SUPERADMIN", status: "ACTIVE", id: { not: userId } },
      });
      if (others === 0) {
        return NextResponse.json(
          { message: "You are the only super admin. Make someone else a super admin before deleting this account." },
          { status: 409 }
        );
      }
    }

    const breeder = await prisma.breeder.findUnique({
      where: { userId },
      select: { id: true },
    });

    const birds = breeder
      ? await prisma.bird.findMany({
          where: { breederId: breeder.id },
          select: { id: true, imageKey: true, birdImages: { select: { s3Key: true } } },
        })
      : [];
    const birdIds = birds.map((b) => b.id);

    // Collected before the rows change so the files can go once the database
    // commit has succeeded.
    const fileKeys = [
      user.imageKey,
      user.ssnDocKey,
      user.taxDocKey,
      ...birds.flatMap((b) => [b.imageKey, ...b.birdImages.map((i) => i.s3Key)]),
    ].filter((k): k is string => !!k);

    const now = new Date();

    await prisma.$transaction(async (tx) => {
      await tx.session.deleteMany({ where: { userId } });
      await tx.account.deleteMany({ where: { userId } });
      await tx.pushDevice.deleteMany({ where: { userId } });
      await tx.notification.deleteMany({ where: { userId } });
      await tx.userPermission.deleteMany({ where: { userId } });

      if (birdIds.length) {
        await tx.birdImage.deleteMany({ where: { birdId: { in: birdIds } } });
        await tx.birdNote.deleteMany({ where: { birdId: { in: birdIds } } });
        await tx.bird.updateMany({
          where: { id: { in: birdIds } },
          data: { image: null, imageKey: null, note: null, healthNote: null },
        });
      }
      // Notes this person left on other people's birds stay, without their name.
      await tx.birdNote.updateMany({
        where: { authorId: userId },
        data: { authorId: null, authorName: null },
      });

      if (breeder) {
        await tx.breeder.update({
          where: { id: breeder.id },
          data: {
            firstName: "Deleted",
            lastName: "user",
            email: null,
            email2: null,
            phone: null,
            cell: null,
            fax: null,
            sms: null,
            address1: null,
            city1: null,
            state1: null,
            zip1: null,
            address2: null,
            city2: null,
            state2: null,
            zip2: null,
            country: null,
            country2: null,
            webAddress: null,
            ssn: null,
            taxNumber: null,
            loginName: null,
            loginPassword: null,
            note: null,
            pictureId: null,
            defNameAgn: null,
            defNameAs: null,
            statusDate: now,
          },
        });
      }

      // The organiser record is the organisation's (its events, fee and prize
      // schemes point at it), not the person's: unlink it rather than delete it.
      await tx.organizerData.updateMany({
        where: { userId },
        data: { userId: null, password: null },
      });

      await tx.user.update({
        where: { id: userId },
        data: {
          name: "Deleted",
          lastName: "user",
          // Email is unique and required: a placeholder on a reserved domain
          // frees the real address so the person could sign up again later.
          email: `deleted-${userId}@deleted.invalid`,
          emailVerified: false,
          image: null,
          imageKey: null,
          username: null,
          displayUsername: null,
          country: null,
          state: null,
          city: null,
          address: null,
          postalCode: null,
          phoneNumber: null,
          webAddress: null,
          ssn: null,
          note: null,
          taxNumber: null,
          loftName: null,
          timezone: null,
          legalName: null,
          ssnDocKey: null,
          taxDocKey: null,
          status: "INACTIVE",
          statusDate: now,
        },
      });
    });

    // Best effort: a file that fails to delete must not undo a deletion the
    // database has already made.
    await Promise.allSettled(fileKeys.map((key) => deleteFromR2(key)));

    return NextResponse.json({ message: "Your account has been deleted." });
  } catch (error) {
    console.error("Error deleting account:", error);
    return NextResponse.json({ message: "Could not delete the account. Please try again." }, { status: 500 });
  }
}
