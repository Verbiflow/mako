/** The slug also names the directory of paired paintings. Warm and cool inks come from the local light. */
export const PLACES = [
  { name: "Chicago", id: "chicago", shore: "Lake Michigan", night: 258, day: 224, glow: 76, ink: 253 },
  { name: "San Francisco", id: "san-francisco", shore: "Golden Gate", night: 346, day: 67, glow: 52, ink: 20 },
  { name: "San Jose", id: "san-jose", shore: "Guadalupe River", night: 186, day: 143, glow: 43, ink: 172 },
  { name: "Fort Wayne", id: "fort-wayne", shore: "St. Marys River", night: 294, day: 78, glow: 81, ink: 307 },
  { name: "Muharraq", id: "muharraq", shore: "Bahrain", night: 207, day: 72, glow: 67, ink: 201 },
  { name: "Jeddah", id: "jeddah", shore: "Red Sea · Saudi Arabia", night: 280, day: 180, glow: 28, ink: 11 },
  { name: "Indianapolis", id: "indianapolis", shore: "White River", night: 243, day: 109, glow: 111, ink: 247 },
  { name: "Brooklyn", id: "brooklyn", shore: "DUMBO · East River", night: 27, day: 53, glow: 194, ink: 34 },
  { name: "Manhattan", id: "manhattan", shore: "Hudson River", night: 280, day: 296, glow: 170, ink: 276 },
  { name: "Staten Island", id: "staten-island", shore: "The Narrows", night: 232, day: 208, glow: 353, ink: 350 },
] as const

export function placeNamed(name: string) {
  return PLACES.find((place) => place.name === name)
}
