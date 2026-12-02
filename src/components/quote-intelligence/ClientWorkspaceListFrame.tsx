import { useMemo, type ReactNode } from "react";
import { PlusSquare } from "lucide-react";
import { AuthBootstrapScreen } from "@/components/auth/AuthBootstrapScreen";
import { WorkspaceAccountMenu } from "@/components/chat/WorkspaceAccountMenu";
import { QuoteIntelligenceLanding } from "@/components/quote-intelligence/QuoteIntelligenceLanding";
import { QuoteIntelligenceShell } from "@/components/quote-intelligence/QuoteIntelligenceShell";
import { SignInDialog } from "@/components/SignInDialog";
import { useClientWorkspaceNotifications } from "@/features/notifications/use-client-workspace-notifications";
import type { useClientHomeController } from "@/features/quotes/use-client-home-controller";

type ClientWorkspaceListFrameProps = Readonly<{
  controller: ReturnType<typeof useClientHomeController>;
  title: string;
  bootstrapMessage: string;
  children: ReactNode;
}>;

/**
 * The signed-in frame shared by the Projects, Assemblies and Parts lists: auth restore, the
 * signed-out landing, and the shell with its upload and account slots.
 */
export function ClientWorkspaceListFrame({
  controller,
  title,
  bootstrapMessage,
  children,
}: ClientWorkspaceListFrameProps) {
  const jobIds = useMemo(() => controller.accessibleJobs.map((job) => job.id), [controller.accessibleJobs]);
  const notificationCenter = useClientWorkspaceNotifications(controller, jobIds);

  if (controller.isAuthInitializing && (!controller.user || !controller.isVerifiedAuth)) {
    return <AuthBootstrapScreen message={bootstrapMessage} />;
  }

  if (!controller.user) {
    return (
      <>
        <QuoteIntelligenceLanding
          onUpload={controller.newJobFilePicker.openFilePicker}
          onSignIn={() => controller.openAuth("signin")}
          onCreateAccount={() => controller.openAuth("signup")}
        />
        <SignInDialog
          open={controller.isAuthDialogOpen}
          onOpenChange={controller.setIsAuthDialogOpen}
          initialMode={controller.authDialogMode}
        />
      </>
    );
  }

  const uploadSlot = (
    <>
      <input
        ref={controller.newJobFilePicker.inputRef}
        type="file"
        accept={controller.newJobFilePicker.accept}
        multiple
        className="sr-only"
        onChange={controller.newJobFilePicker.handleFileInputChange}
        aria-label="Choose part files to upload"
      />
      <button
        type="button"
        aria-label="Upload"
        onClick={controller.newJobFilePicker.openFilePicker}
        className="inline-flex h-11 w-11 items-center justify-center gap-2 border border-paper-hairline bg-paper-surface text-[12px] font-medium transition-colors hover:bg-paper-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-paper-red sm:h-auto sm:min-h-10 sm:w-auto sm:px-3"
      >
        <PlusSquare className="h-4 w-4" aria-hidden="true" />
        <span className="hidden sm:inline">Upload</span>
      </button>
    </>
  );
  const accountSlot = (
    <WorkspaceAccountMenu
      notificationCenter={notificationCenter}
      user={controller.user}
      compact
      activeMembership={controller.activeMembership}
      onSignOut={controller.signOut}
    />
  );

  return (
    <QuoteIntelligenceShell
      title={title}
      foundingBetaAccess={{
        organizationId: controller.activeMembership?.organizationId,
        userId: controller.user.id,
        enabled: controller.isVerifiedAuth,
      }}
      uploadSlot={uploadSlot}
      accountSlot={accountSlot}
    >
      {children}
    </QuoteIntelligenceShell>
  );
}
