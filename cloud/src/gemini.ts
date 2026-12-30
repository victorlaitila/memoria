/** The website through which Gemini, and many other apps that work with Google, receive access. */
export const GOOGLE = 'oauth-redirect.googleusercontent.com';

const ID =
  /^https:\/\/accountlinking\.google\.com\/clientidmetadata\/user_bound_provider\/(user_bound_custom-mcp-[\w-]+)$/;

/** Whether this is a page that Google makes for someone's own custom app in Gemini. Only the end differs between people. */
export const isGeminiId = (clientId: string) => ID.test(clientId);

/** Whether the access also goes back to that same custom app, and not to another one on Google's website. */
export const isGemini = (clientId: string, redirectUri: string) => {
  const name = ID.exec(clientId)?.[1];
  return name !== undefined && redirectUri === `https://${GOOGLE}/r/${name}`;
};
