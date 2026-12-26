/**
 * plywood against chant's product contract. src/product-declaration.ts says
 * how plywood stands on each capability; the suite is chant's.
 *
 * plywood reads the origin remote with chant's forge-remote, which chant
 * exports and its list of product entries leaves out, so the test adds it.
 */
import { describeProductConformance } from "@intentius/chant/product/conformance/vitest";
import { SUPPORTED_PRODUCT_SUBPATHS } from "@intentius/chant/product/subpaths";
import { declaration } from "../src/product-declaration";

describeProductConformance(declaration, { supportedSubpaths: [...SUPPORTED_PRODUCT_SUBPATHS, "@intentius/chant/forge-remote"] });
