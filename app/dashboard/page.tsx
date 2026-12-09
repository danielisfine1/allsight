import { redirect } from "next/navigation";

// The old placeholder. Sign-in and sign-up still land here; "/" sends a
// signed-in user into the app shell and everyone else to the start page.
export default function DashboardPage() {
  redirect("/");
}
