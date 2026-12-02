/**
 * 32-bit descriptor for a block type and its state:
 * - High 16 bits: packed state bitfield
 * - Low 16 bits: block type ID
 */
export type BlockDescriptor = number;
