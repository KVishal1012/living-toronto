import { defineConfig } from 'vitest/config';
import { heightAudit } from './server/src/core/layers.ts';
import { cityId } from './shared/city.ts';
// The engine's tests, and the tests of the city in use (CITY, boston when unset).
export default defineConfig({ define: { __HEIGHT_AUDIT__: heightAudit('cities/' + cityId()), __CITY__: "undefined" }, test: { include: ['tests/**/*.test.ts', `cities/${cityId()}/tests/**/*.test.ts`], testTimeout: 15000 } });
