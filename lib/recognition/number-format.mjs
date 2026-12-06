export const STANDARD_FRACTION = /^\d{1,3}\/\d{1,3}$/u;
export const EXTENDED_FRACTION = /^\d{4}\/\d{1,3}$/u;

export const FRACTION_IN_TEXT =
  /(?<![\p{L}\p{N}])(?<!\/\s*)\d{1,4}\s*\/\s*\d{1,3}(?![\p{L}\p{N}]|\s*\/)/gu;
