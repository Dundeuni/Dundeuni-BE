import { validate } from 'class-validator';
import { UpdateSharingSettingsDto } from '../src/domains/family/family.dto';

describe('Family sharing PATCH validation', () => {
  it.each(['sharingEnabled', 'textSharingEnabled', 'imageSharingEnabled'])(
    'requires a boolean for %s when supplied',
    async (key) => {
      for (const value of [null, 1, 0, 'false', 'true', [], {}]) {
        const dto = Object.assign(new UpdateSharingSettingsDto(), {
          [key]: value,
        });
        expect(await validate(dto)).toEqual([
          expect.objectContaining({ property: key }),
        ]);
      }
    },
  );
});
