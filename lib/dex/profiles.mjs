export const categories = [
  "regional",
  "alternate",
  "cosmetic",
  "costume",
  "mega",
  "primal",
  "gigantamax",
  "battle",
];
export const defaultCategories = ["regional", "alternate", "mega", "primal", "gigantamax"];
export const profiles = [
  { id: "species", form_mode: "species", form_categories: defaultCategories },
  { id: "visual", form_mode: "forms", form_categories: defaultCategories },
  { id: "all", form_mode: "forms", form_categories: categories },
];
