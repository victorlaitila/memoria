/** The user's date as YYYY-MM-DD. The Mac knows its time zone; online, TIME_ZONE says which one to use. */
export const localDate = (date = new Date()) => date.toLocaleDateString('sv', { timeZone: process.env.TIME_ZONE });
