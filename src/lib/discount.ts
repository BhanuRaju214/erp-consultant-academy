/** Price fields a course needs for showing a discount ("was" price struck through, "% off"). */
export interface DiscountablePrice {
  enrollmentMode: string;
  pricePaise: number | null;
  compareAtPricePaise: number | null;
}

/** The original price to show struck through, when one is set above the real price of a paid course. */
export function wasPricePaise(program: DiscountablePrice): number | null {
  if (program.enrollmentMode !== "paid" || !program.pricePaise || !program.compareAtPricePaise) return null;
  return program.compareAtPricePaise > program.pricePaise ? program.compareAtPricePaise : null;
}

/** Whole-percent discount from the original price, rounded down so it never overstates the saving. */
export function percentOff(program: DiscountablePrice): number | null {
  const was = wasPricePaise(program);
  if (!was) return null;
  return Math.floor(((was - program.pricePaise!) / was) * 100) || null;
}
