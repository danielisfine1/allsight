import { createAuthClient } from "better-auth/react";

// Browser-side auth, for client components:
//   authClient.signUp.email({ name, email, password })
//   authClient.signIn.email({ email, password })
//   authClient.signOut()
//   const { data: session } = authClient.useSession();
export const authClient = createAuthClient();
