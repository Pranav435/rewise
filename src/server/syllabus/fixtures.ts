/**
 * Mock-mode syllabus (no network, no model): CBSE Class 10 Science and Mathematics, as the chapters of the current
 * (rationalised, 2023-24 onwards) NCERT textbooks that CBSE prescribes. Used by tests, e2e and demo mode only; live
 * mode reads the board's own documents (service.ts).
 */
import type { BoardId } from "@shared/account";
import type { Level } from "@shared/level";
import type { Syllabus } from "@shared/syllabus";

const NCERT = { url: "https://ncert.nic.in/textbook.php", year: "2025-26" } as const;

const CBSE_10: Omit<Syllabus, "fetchedAt"> = {
  board: "cbse",
  level: "class-10",
  subjects: [
    {
      subject: "Science",
      source: { ...NCERT, title: "NCERT Science textbook for Class 10 (demo data)" },
      units: [
        { title: "Chemical Reactions and Equations", topics: ["Chemical equations and balancing them", "Types of chemical reactions: combination, decomposition, displacement, double displacement", "Oxidation and reduction", "Corrosion and rancidity"] },
        { title: "Acids, Bases and Salts", topics: ["Properties and reactions of acids and bases", "The pH scale and its importance in everyday life", "Salts: common salt, bleaching powder, baking soda, washing soda, plaster of Paris"] },
        { title: "Metals and Non-metals", topics: ["Physical and chemical properties", "Reactivity series", "Ionic compounds", "Extraction of metals", "Corrosion and its prevention"] },
        { title: "Carbon and its Compounds", topics: ["Covalent bonding", "Versatile nature of carbon and homologous series", "Functional groups", "Chemical properties of carbon compounds", "Ethanol and ethanoic acid", "Soaps and detergents"] },
        { title: "Life Processes", topics: ["Nutrition: autotrophic and heterotrophic, human digestion", "Respiration", "Transportation in humans and in plants", "Excretion"] },
        { title: "Control and Coordination", topics: ["Nervous system and reflex action", "Human brain", "Coordination in plants", "Hormones in animals"] },
        { title: "How do Organisms Reproduce?", topics: ["Modes of asexual reproduction", "Sexual reproduction in flowering plants", "Human reproductive system", "Reproductive health"] },
        { title: "Heredity", topics: ["Inherited traits", "Mendel's contributions", "How traits are expressed", "Sex determination"] },
        { title: "Light – Reflection and Refraction", topics: ["Reflection by spherical mirrors", "Mirror formula and magnification", "Refraction and refractive index", "Spherical lenses, lens formula and power"] },
        { title: "The Human Eye and the Colourful World", topics: ["The human eye", "Defects of vision and their correction", "Refraction through a prism and dispersion", "Atmospheric refraction", "Scattering of light"] },
        { title: "Electricity", topics: ["Electric current, potential difference and circuits", "Ohm's law and resistance", "Resistors in series and in parallel", "Heating effect of current", "Electric power"] },
        { title: "Magnetic Effects of Electric Current", topics: ["Magnetic field and field lines", "Field due to a current-carrying conductor", "Force on a current-carrying conductor", "Domestic electric circuits"] },
        { title: "Our Environment", topics: ["Ecosystem and its components", "Food chains and webs", "Ozone layer depletion", "Managing the garbage we produce"] },
      ],
    },
    {
      subject: "Mathematics",
      source: { ...NCERT, title: "NCERT Mathematics textbook for Class 10 (demo data)" },
      units: [
        { title: "Real Numbers", topics: ["Fundamental Theorem of Arithmetic", "Irrational numbers"] },
        { title: "Polynomials", topics: ["Zeroes of a polynomial", "Relationship between zeroes and coefficients"] },
        { title: "Pair of Linear Equations in Two Variables", topics: ["Graphical method", "Substitution and elimination methods"] },
        { title: "Quadratic Equations", topics: ["Solution by factorisation", "Nature of roots"] },
        { title: "Arithmetic Progressions", topics: ["nth term", "Sum of the first n terms"] },
        { title: "Triangles", topics: ["Similar triangles", "Criteria for similarity", "Basic Proportionality Theorem"] },
        { title: "Coordinate Geometry", topics: ["Distance formula", "Section formula"] },
        { title: "Introduction to Trigonometry", topics: ["Trigonometric ratios", "Ratios of specific angles", "Trigonometric identities"] },
        { title: "Some Applications of Trigonometry", topics: ["Heights and distances"] },
        { title: "Circles", topics: ["Tangent to a circle", "Number of tangents from a point"] },
        { title: "Areas Related to Circles", topics: ["Areas of sectors and segments"] },
        { title: "Surface Areas and Volumes", topics: ["Surface area and volume of combinations of solids"] },
        { title: "Statistics", topics: ["Mean, median and mode of grouped data"] },
        { title: "Probability", topics: ["Theoretical probability"] },
      ],
    },
  ],
};

export function mockSyllabus(board: BoardId, level: Level, now: number): Syllabus | null {
  if (board === "cbse" && level === "class-10") return { ...structuredClone(CBSE_10), fetchedAt: now };
  return null;
}
