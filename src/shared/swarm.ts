// Visitors to the homepage swim there for each other: a butterfly in the sky that turns into a jellyfish in
// the sea, with a name tag. A device's name comes from its id (random, kept in its browser), so nobody picks
// what the others see, and the id itself is only ever sent to the server.

const ADJECTIVES = [
  "Amber", "Breezy", "Bubbly", "Cozy", "Dreamy", "Fizzy", "Frosty", "Gentle",
  "Glossy", "Golden", "Lilac", "Lucky", "Mellow", "Minty", "Misty", "Peachy",
  "Pearly", "Rosy", "Silky", "Sleepy", "Snowy", "Sparkly", "Starry", "Sugary",
  "Sunny", "Swift", "Teal", "Tiny", "Velvet", "Wavy", "Zesty", "Shiny",
] as const;
const NOUNS = [
  "Biscuit", "Breeze", "Bubble", "Button", "Clover", "Cloud", "Comet", "Coral",
  "Dewdrop", "Ember", "Kelp", "Lagoon", "Lantern", "Marble", "Meadow", "Minnow",
  "Mochi", "Nimbus", "Pebble", "Petal", "Pixel", "Prism", "Pudding", "Puddle",
  "Ripple", "Shell", "Sprinkle", "Sprout", "Tadpole", "Teacup", "Willow", "Lily",
] as const;

// a device id: 32 lowercase hex digits; a tab's secret token has the same shape
export const isToken = (value: string): boolean => /^[0-9a-f]{32}$/.test(value);

// FNV-1a
const hash = (text: string): number => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
};

export const visitorName = (deviceId: string): string => {
  const h = hash(deviceId);
  return `${ADJECTIVES[h & 31]} ${NOUNS[(h >>> 5) & 31]}`;
};

// the colour of a visitor's creature and tag (a hue, degrees), the same for everyone who sees it
export const hueOf = (name: string): number => hash(name) % 360;

// Positions are in the scene's own units so they line up on any screen: x is a fraction of the page width,
// y is world px over the viewport height (the waterline is at .86, the sea floor around 1.84).
export const SWARM_X = [0, 1] as const;
export const SWARM_Y = [-0.2, 2] as const;

// what the stream sends: first a `hello` event with you, then on every change everyone placed, as
// [public id, name, x, y]
export type SwarmHello = { you: string; name: string };
export type SwarmVisitor = [id: string, name: string, x: number, y: number];
