/**
 * Weather questions that may name a place (BU-9's two cold checks, EVA11): each stands the fast
 * weather lookup, the read done ahead of it and the speculation that reads its arguments down in
 * every zone, so the model reads the place and gives it to the weather tool. Before EVA11 the
 * reader sent "aaj ka", "kal subah", "Goa ka", "this week", "what's the", "work", "home", "the
 * office", "today's", "my area" and "the beach" to the forecast source as places, and answered
 * "Mumbai mein" for the zone's own city.
 */
export const mayNameAPlace = [
  // The second cold check's list.
  "aaj ka mausam kaisa hai?",
  "kal subah mausam kaisa rahega?",
  "Goa ka mausam kaisa hai?",
  "weather for this week?",
  "what's the weather like this week?",
  "will it rain at work today?",
  "is it cold at home?",
  "weather at the office?",
  "today's weather?",
  "weather in my area",
  "is it windy at the beach?",
  "Mumbai mein baarish hogi kya?",
  // The first cold check's list.
  "shaam mein baarish hogi kya?",
  "office ja raha hoon, barish hogi?",
  "going to the gym, will it rain?",
  "heading to work, is it going to rain?",
  "going to Goa tomorrow, will it rain?",
  // Places named in the shapes the reader once took as places, and a few more.
  "is hafte mein baarish hogi?",
  "ghar ja raha hoon baarish hogi kya",
  "going to school tomorrow, will it rain?",
  "aaj Goa mein baarish hogi kya?",
  "main kal Goa ja raha hoon, mausam kaisa hoga?",
  "will it rain in Goa?",
  "mausam in Mumbai kal",
  "weather in Sydney tomorrow?",
  "Goa weather tomorrow?",
  "rain Mumbai today?",
] as const;

/**
 * A place said with no preposition, marker or capital (EVA14): no pre-filter catches it, so only the
 * fast lookup's proof that every word is a plain weather question's stands it down, where before it
 * answered for the zone's city. The read done ahead may still read the zone's city for these, taken
 * only by the weather tool's own call of the very same request.
 */
export const placeWithNoMarker = [
  "mumbai rain today?",
  "weather near bondi",
  "delhi barish?",
  "perth hot tomorrow?",
  "will it rain near parramatta",
  "will it snow upstate tomorrow?",
] as const;
