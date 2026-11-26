// Types for stage.js, so the tests can check it.

import type { PlanFixture, Point } from '../patch/plan.d.ts';

export const PLAN_ASPECT: number;
export const BEAM_HALF_SPREAD: number;
export const BEAM_REACH: number;
export function barAxis(f: PlanFixture): { length: number; thickness: number; angle: number };
export function along(length: number, angle: number): Point;
export function barEnds(f: PlanFixture): [Point, Point];
export function beamCone(f: PlanFixture): { lamp: Point; left: Point; right: Point; tip: Point };
export function beamHalfWidth(f: PlanFixture): number;
export function outlineCells(box: { left: number; top: number; width: number; height: number }, count: number, reversed?: boolean): [number, number][][];

export const DOT_LAYOUTS: readonly ['row', 'grid', 'ring', 'flower'];
export function flowerFits(count: number): boolean;
export function gridColumns(count: number, aspect: number, perRow?: number | null): number;
export type CellFixture = { shape?: string; layout?: string; perRow?: number | null; snake?: boolean; reversed?: boolean };
export type Cell = { x: number; y: number; w: number; h: number; segment: number };
export function cellsOf(f: CellFixture, count: number, box: { left: number; top: number; width: number; height: number; aspect?: number }): { kind: 'dots' | 'panel'; cells: Cell[] };
export function planCells(f: CellFixture & { x: number; y: number; w?: number; h?: number }, count: number): { kind: 'dots' | 'panel'; cells: Cell[] };
