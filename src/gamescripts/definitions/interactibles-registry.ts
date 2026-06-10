export enum INTERACTIBLE {
   DUMMY_CUBE = 'DUMMY_CUBE',
   LAMP = 'LAMP',
}

export const INTERACTIBLES = {
   [INTERACTIBLE.DUMMY_CUBE]: {
      name: 'Dummy Cube',
      description: 'A cube that wants to talk.',
   },
   [INTERACTIBLE.LAMP]: {
      name: 'Lamp',
      description: 'A lamp that provides light.',
   },
};
