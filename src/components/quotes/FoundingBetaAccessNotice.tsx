import { ExternalLink, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  FOUNDING_BETA_SUPPORT_EMAIL,
  getFoundingBetaUploadMessage,
} from "@/features/quotes/founding-beta-access";
import { useFoundingBetaAccess } from "@/features/quotes/use-founding-beta-access";

type FoundingBetaAccessNoticeProps = Readonly<{
  organizationId?: string;
  userId?: string;
  enabled?: boolean;
  className?: string;
}>;

function noticeAcceptanceError(error: unknown): string {
  if (error instanceof Error) {
    switch (error.message) {
      case "The current Founding Beta notice must be accepted.":
        return "The current access notice must be accepted.";
      case "Founding Beta access and current notice acceptance are required.":
        return "Access and current notice acceptance are required.";
      case "You do not have access to this Founding Beta organization.":
        return "You do not have access to this organization.";
      case "This organization is not currently enrolled in the Founding Beta.":
        return "This organization is not currently enrolled for access.";
    }
  }
  return "Unable to accept the current notice.";
}

export function FoundingBetaAccessNotice({
  organizationId,
  userId,
  enabled = true,
  className = "",
}: FoundingBetaAccessNoticeProps) {
  if (!enabled || !organizationId || !userId) {
    return null;
  }

  return (
    <ConnectedFoundingBetaAccessNotice
      organizationId={organizationId}
      userId={userId}
      className={className}
    />
  );
}

function ConnectedFoundingBetaAccessNotice({
  organizationId,
  userId,
  className,
}: Readonly<Required<Pick<FoundingBetaAccessNoticeProps, "organizationId" | "userId" | "className">>>) {
  const access = useFoundingBetaAccess({ organizationId, userId, enabled: true });

  if (access.status === "eligible") {
    return null;
  }

  const handleAccept = async () => {
    try {
      await access.acceptNotice();
      toast.success("Notice accepted. New-part access is ready.");
    } catch (error) {
      toast.error(noticeAcceptanceError(error));
    }
  };

  return (
    <section
      aria-live="polite"
      aria-label="New-part access"
      className={cn("border-y border-border bg-muted px-4 py-3 text-sm text-foreground md:px-6", className)}
    >
      <p className="font-medium">New-part access</p>
      <p className="mt-1 text-muted-foreground">{getFoundingBetaUploadMessage(access.status)}</p>
      {access.status === "notice_required" && access.access ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <a className="underline underline-offset-4" href={access.access.termsPath} target="_blank" rel="noreferrer">
            Beta terms <ExternalLink className="ml-1 inline h-3 w-3" aria-hidden="true" />
          </a>
          <a className="underline underline-offset-4" href={access.access.privacyPath} target="_blank" rel="noreferrer">
            Privacy
          </a>
          <Button type="button" size="sm" onClick={() => void handleAccept()} disabled={access.isAcceptingNotice}>
            {access.isAcceptingNotice ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            Accept current notice
          </Button>
        </div>
      ) : null}
      {access.status === "not_enrolled" || access.status === "revoked" || access.status === "unavailable" ? (
        <a className="mt-2 inline-block underline underline-offset-4" href={`mailto:${FOUNDING_BETA_SUPPORT_EMAIL}`}>
          Contact support
        </a>
      ) : null}
    </section>
  );
}
