import { applyDecorators } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length, Matches } from 'class-validator';

export function NewPassword() {
  return applyDecorators(
    ApiProperty({
      minLength: 8,
      maxLength: 20,
      writeOnly: true,
      description: '8~20자, 영문·숫자·특수문자 각각 하나 이상',
    }),
    IsString(),
    Length(8, 20),
    Matches(
      // eslint-disable-next-line no-control-regex -- Passwords must not contain control characters.
      /^(?=.*[A-Za-z])(?=.*[0-9])(?=.*[^A-Za-z0-9\s])[^\u0000-\u001f\u007f]{8,20}$/,
      {
        message: '비밀번호는 8~20자로 영문, 숫자, 특수문자를 포함해야 합니다.',
      },
    ),
  );
}
