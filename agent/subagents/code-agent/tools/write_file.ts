/**
 * eve's `write_file`, on this job's own machine: a whole file at once, read before it is replaced.
 * Nothing it writes leaves the machine but through `hand_back_file`, so it asks nobody.
 */
export { default } from "eve/tools/write_file";
