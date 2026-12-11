// Deliberate violation: platform depends on a domain module.
import { secret } from '../../modules/beta';
export const bad = secret;
