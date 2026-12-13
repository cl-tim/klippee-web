// All Gridfinity models share this tree. Keep its paths intact for relative
// includes and fetch the whole tree in one chunk when a model needs it.
const root = "./scad/gridfinity/";
const includes = import.meta.glob<string>("./scad/gridfinity/src/**/*.scad", {
  eager: true,
  import: "default",
  query: "?raw",
});

export const gridfinityIncludes = Object.entries(includes).map(([path, source]) => ({
  name: path.slice(root.length),
  source,
}));
