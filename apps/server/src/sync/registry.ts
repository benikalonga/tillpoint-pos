import { posCommands } from '../domain/pos';
import type { CommandRegistry } from './engine';

export const registry: CommandRegistry = {
  ...posCommands,
};
