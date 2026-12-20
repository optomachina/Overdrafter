import { Link, Navigate, useSearchParams } from "react-router-dom";
import { OverDrafterMark } from "@/components/OverDrafterMark";
import { AuthPanel } from "@/components/auth/AuthPanel";
import { FOUNDING_BETA_POLICY_LINKS } from "@/lib/founding-beta-policy";

const SignIn = () => {
  const [searchParams] = useSearchParams();
  const signInUrl = searchParams.get("app") === "ios" ? "/?auth=signin&app=ios" : "/?auth=signin";

  if (searchParams.get("mode") !== "recovery") {
    return <Navigate to={signInUrl} replace />;
  }

  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-5 bg-background px-4 py-6 text-foreground">
      <div className="flex items-center gap-2 text-xl font-semibold tracking-tight">
        <OverDrafterMark className="size-7" />
        OverDrafter
      </div>
      <h1 className="sr-only">Reset your password</h1>
      <AuthPanel className="max-w-md bg-card text-card-foreground shadow-sm" initialMode="update-password" />
      <Link className="text-sm font-medium underline underline-offset-4" to={signInUrl} replace>
        Back to log in
      </Link>
      <footer className="flex gap-4 text-sm text-muted-foreground">
        <a href={FOUNDING_BETA_POLICY_LINKS.terms}>Beta Terms</a>
        <a href={FOUNDING_BETA_POLICY_LINKS.privacy}>Privacy notice</a>
      </footer>
    </main>
  );
};

export default SignIn;
