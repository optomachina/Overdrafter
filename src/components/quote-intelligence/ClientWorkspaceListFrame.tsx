import { useMemo, type ReactNode } from "react";
import { AuthBootstrapScreen } from "@/components/auth/AuthBootstrapScreen";
import { WorkspaceAccountMenu } from "@/components/chat/WorkspaceAccountMenu";
import { QuoteIntelligenceLanding } from "@/components/quote-intelligence/QuoteIntelligenceLanding";
import { QuoteIntelligenceShell } from "@/components/quote-intelligence/QuoteIntelligenceShell";
import { WorkspaceUploadControl } from "@/components/quote-intelligence/WorkspaceUploadControl";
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
    <WorkspaceUploadControl
      inputRef={controller.newJobFilePicker.inputRef}
      accept={controller.newJobFilePicker.accept}
      onChange={controller.newJobFilePicker.handleFileInputChange}
      onOpen={controller.newJobFilePicker.openFilePicker}
    />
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
