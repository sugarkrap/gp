export enum INTERACTIBLE {
   DUMMY_CUBE = 'DUMMY_CUBE',
}

export const INTERACTIBLES = {
   DUMMY_CUBE: {
      name: INTERACTIBLE.DUMMY_CUBE,
      description: 'A cube that wants to talk.',
   },
} as const;
