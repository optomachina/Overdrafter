export const UNCONFIRMED_CHOICE = "The last quote change could not be confirmed. Further changes and supplier links for this part are paused.";

export class UncertainQuoteSave extends Error {
  constructor() {
    super(UNCONFIRMED_CHOICE);
  }
}
