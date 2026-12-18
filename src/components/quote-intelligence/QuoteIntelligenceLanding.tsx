import { AnonymousHomeLanding } from "./AnonymousHomeLanding";

type QuoteIntelligenceLandingProps = {
  readonly onUpload: () => void;
  readonly onSignIn: () => void;
  readonly onCreateAccount: () => void;
  readonly isUploadDisabled?: boolean;
};

/** Signed-out workspace links keep the upload intent through the existing auth gate. */
export function QuoteIntelligenceLanding({ onCreateAccount, ...props }: QuoteIntelligenceLandingProps) {
  return <AnonymousHomeLanding {...props} onSignUp={onCreateAccount} />;
}
