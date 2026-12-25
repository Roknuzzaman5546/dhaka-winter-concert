export function formatBdt(poisha: number): string {
  const bdt = poisha / 100;
  // Whole amounts show without decimals (BDT 7,220); amounts with
  // poisha show two decimals (BDT 343.80), so the breakdown matches
  // the API exactly instead of rounding the fee or VAT.
  return `BDT ${bdt.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

export function formatPoishaLine(poisha: number): string {
  return formatBdt(poisha);
}
