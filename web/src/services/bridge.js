/**
 * Most między stroną a botem Discord. Bot rejestruje tu swoje funkcje po starcie.
 * Gdy bota nie ma (brak tokenu), strona działa dalej - tikety są tylko na stronie.
 */
export const discord = {
  ready: false,
  /** @type {(ticket:object, opts:{title:string,intro:object,userId:string}) => Promise<string|null>} */
  async createTicketChannel() { return null; },
  /** @type {(ticket:object, message:object) => Promise<string|null>} */
  async postToTicket() { return null; },
  /** @type {(ticket:object, content:object) => Promise<void>} */
  async postSystemToTicket() {},
  /** @type {(ticket:object) => Promise<void>} */
  async closeTicketChannel() {},
  /** @type {(userId:string) => Promise<boolean>} */
  async hasAdminRole() { return false; },
  /** @type {(ticket:object) => Promise<void>} */
  async refreshTicketControls() {},
};
