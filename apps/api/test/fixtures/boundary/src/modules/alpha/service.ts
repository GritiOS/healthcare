// Deliberate violation: reaches into another module's internals.
import { secret } from '../beta/internal/secret';
export const useIt = () => secret;
