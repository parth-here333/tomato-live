export const brands = [
  "Forno 23",
  "Bun Theory",
  "Dum House",
  "Dakshin Café",
  "Tandoor & Co.",
  "Red Wok",
  "Cocoa Room",
  "Mango Club",
  "Gujarat Kitchen",
];
export const categories = [
  "Pizza",
  "Burgers",
  "Biryani",
  "South Indian",
  "North Indian",
  "Chinese",
  "Desserts",
  "Beverages",
  "Gujarati",
];
const titles = [
  "Basil Margherita",
  "Crunchy aloo burger",
  "Chicken dum biryani",
  "Masala dosa",
  "Paneer tikka masala",
  "Chilli garlic noodles",
  "Fudge brownie sundae",
  "Alphonso lassi",
  "Gujarati thali",
];
const notes = [
  "Slow-fermented crust, fresh basil and mozzarella",
  "Spiced potato patty, cheddar and house sauce",
  "Saffron basmati, fried onions and mint raita",
  "Crisp rice crêpe, potato masala and coconut chutney",
  "Smoked paneer, tomato gravy and butter naan",
  "Hand-tossed noodles with spring onion and sesame",
  "Dark chocolate, vanilla ice cream and toasted nuts",
  "Fresh mango, thick yogurt and a pinch of cardamom",
  "Seasonal sabzi, dal, roti, rice and a sweet",
];
export const food = titles.map((title, i) => ({
  title,
  desc: notes[i],
  price: [329, 189, 299, 149, 269, 209, 169, 99, 249][i],
  index: i,
}));
export const menu = (i: number) =>
  [...new Set([i % 9, [1, 0, 4, 8, 8, 1, 0, 3, 4][i % 9], 6, 7])].map(
    (x) => food[x],
  );
export type Cart = Record<number, number>;
export const total = (cart: Cart) =>
  Object.entries(cart).reduce(
    (n, [i, q]) => n + food[Number(i)].price * q * 100,
    0,
  );
export const money = (n: number) => "₹" + (n / 100).toLocaleString("en-IN");
export type Point = { lat: number; lng: number };
export const center = { lat: 23.0225, lng: 72.5714 };
export const distance = (a: Point, b: Point) =>
  Math.hypot(
    (b.lat - a.lat) * 111195,
    (b.lng - a.lng) * 111195 * Math.cos((a.lat * Math.PI) / 180),
  );
export function advance(a: Point, b: Point, meters: number) {
  const f = Math.min(1, meters / (distance(a, b) || 1));
  return { lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f };
}
