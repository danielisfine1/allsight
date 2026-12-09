// /internal/whoami: the user the web app says is signed in, from the database.

import { RequestError, uuid, type Body } from "../http.ts";
import { db } from "../db.ts";

export async function whoami(body: Body) {
  const userId = uuid(body, "userId");
  const { rows } = await db().query<{ id: string; name: string; email: string; createdAt: Date }>(
    `select id, name, email, "createdAt" from auth."user" where id = $1`,
    [userId],
  );
  const user = rows[0];
  if (!user) throw new RequestError(404, "not_found", `No user with id ${userId}.`);
  return { user, answeredBy: "server", at: new Date().toISOString() };
}
