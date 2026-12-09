/** Dollars as the Usage & cost page shows them: "$12.30", fractions of a cent to four places. */
export function usd(value: number): string {
  return value.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: value > 0 && value < 0.01 ? 4 : 2 });
}
