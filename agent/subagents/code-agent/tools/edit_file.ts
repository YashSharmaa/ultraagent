/**
 * eve's `edit_file` (rc.4), on this job's own machine: exact replacements in one file, all or
 * none. No edit tool of our own is built (decision HX13, AD3). It is held exactly where
 * `write_file` is, since both change a file, and neither asks: the machine is the job's own.
 */
export { default } from "eve/tools/edit_file";
