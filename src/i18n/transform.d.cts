declare const transformer: { transform: (source: string, filename: string) => { texts: { key: string; line: number }[]; code: string; map: unknown } };
export = transformer;
