export default [
  {
    rules: {
      'indent': ['warn', 3],
      'array-element-newline': ['warn', { minItems: 3 }],
      'object-curly-newline': ['warn', { minProperties: 3, consistent: true }],
      'function-paren-newline': ['warn', { minItems: 3 }],
    },
  },
];
