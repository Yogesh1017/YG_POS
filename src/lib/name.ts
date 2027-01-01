// The name people see on screen: the shop's own, once it is known.
export const APP_NAME = "YG POS";

/** A name typed all in capitals for the printed bill reads easier on screen with only its first letters in capitals. */
export const screenName = (name: string): string =>
  name === name.toUpperCase() ? name.toLowerCase().replace(/(^|[\s.(&/-])(\p{L})/gu, (_, before: string, letter: string) => before + letter.toUpperCase()) : name;

/** What the window, the menu and the sign-in page are called. */
export const appName = (shop: string | null | undefined): string => (shop?.trim() ? screenName(shop.trim()) : APP_NAME);
