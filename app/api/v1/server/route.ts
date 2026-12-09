import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { callServer, ServerError } from "@/lib/server";

// GET /api/v1/server: asks the server who the signed-in user is, to show the
// web app → server → database path works. An example to copy for real endpoints.
export async function GET(request: Request) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    return NextResponse.json({ error: { code: "unauthorized", message: "Sign in first." } }, { status: 401 });
  }
  try {
    const answer = await callServer("/internal/whoami", { userId: session.user.id });
    return NextResponse.json(answer);
  } catch (err) {
    if (err instanceof ServerError) {
      return NextResponse.json({ error: { code: err.code, message: err.message } }, { status: err.status });
    }
    throw err;
  }
}
