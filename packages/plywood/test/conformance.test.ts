/**
 * plywood against chant's product contract. src/product-declaration.ts says
 * how plywood stands on each capability; the suite is chant's.
 */
import { describeProductConformance } from "@intentius/chant/product/conformance/vitest";
import { SUPPORTED_PRODUCT_SUBPATHS } from "@intentius/chant/product/subpaths";
import { declaration } from "../src/product-declaration";

// src/package-trust.ts signs and verifies a release's statement in chant's DSSE envelope, whose entry chant does not list for products.
describeProductConformance(declaration, { supportedSubpaths: [...SUPPORTED_PRODUCT_SUBPATHS, "@intentius/chant/workspace/trust/dsse"] });
