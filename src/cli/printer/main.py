def usage() -> None:
    print(
        """Usage: klippee <command> [options]

Commands:
  init [--desktop|--printer] [base_url repo_id token config_dir]
  target
  check [--diff]
  apply [--yes|--if-clean]
  capture [--note "text"]
  recover [cloud:<id>|local:<name>]
  variables list|set|unset|doctor
  query-box-reset-reason
  upload-diagnostics [klippy.log path]
  upgrade
  install
  install-moonraker
  install-timer
  moonraker-agent (internal; started by the install-moonraker service)
  help, -h, --help
"""
    )


COMMANDS = {
    "init": cmd_init,
    "target": cmd_target,
    "check": cmd_check,
    "apply": cmd_apply,
    "capture": cmd_capture,
    "recover": cmd_recover,
    "variables": cmd_variables,
    "query-box-reset-reason": cmd_query_box_reset_reason,
    "upload-diagnostics": cmd_upload_diagnostics,
    "upgrade": cmd_upgrade,
    "install-moonraker": cmd_install_moonraker,
    "moonraker-agent": cmd_moonraker_agent,
    "install-timer": cmd_install_timer,
    "install": cmd_install,
}


def main(argv: list[str]) -> int:
    command = argv[0] if argv else "help"
    if command in {"help", "-h", "--help"}:
        usage()
        return 0
    handler = COMMANDS.get(command)
    if handler is None:
        raise CliError(f"unknown command: {command}")
    arguments = argv[1:]
    for argument in arguments:
        if argument == "--":
            break
        if argument in {"-h", "--help"}:
            usage()
            return 0
    return handler(arguments)


if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv[1:]))
    except (CliError, OSError) as error:
        eprint_cli_error(error)
        if sys.argv[1:2] == ["install"]:
            eprint("klippee: INSTALLATION FAILED")
        elif sys.argv[1:2] == ["upgrade"]:
            eprint("klippee: UPGRADE FAILED")
        raise SystemExit(1)
