import { ModelName } from '../../api/generated-asset-types';
import { WeaponDefinition } from './weapon-registry.model';

export enum WEAPON {
   EMPTY_HAND = 'empty_hand',
   MOP = 'mop',
}

export const weapons: Partial<Record<WEAPON, WeaponDefinition<ModelName>>> = {
   [WEAPON.MOP]: {
      model: 'Mop',
      label: 'Mop',
      animations: {
         fpsIdle: 'FPS right arm mop idle',
         fpsUse: 'FPS right arm mop action',
      },
      cooldown: {
         type: 'time',
         duration: 1500,
      },
   },
};
