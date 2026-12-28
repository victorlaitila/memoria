-- Opening the app starts the dashboard, quitting it stops the dashboard.
property address : "http://localhost:4747"
property job : "local.memoria.dashboard"

on run
	try
		startDashboard()
	on error
		activate
		display alert "The dashboard didn't start" message "See ~/Library/Logs/memoria-dashboard.log for the reason." as critical
		quit
		return
	end try
	-- The login item sets this, so logging in doesn't open a browser page.
	if (system attribute "MEMORIA_LOGIN") is "" then open location address
end run

on reopen
	open location address
end reopen

on quit
	try
		do shell script "launchctl bootout gui/$(id -u)/" & job
	end try
	continue quit
end quit

on startDashboard()
	set plist to quoted form of (POSIX path of (path to me) & "Contents/Resources/dashboard.plist")
	-- Tries for ten seconds, because an earlier dashboard may still be closing.
	do shell script "for i in $(seq 1 20); do
		launchctl print gui/$(id -u)/" & job & " >/dev/null 2>&1 || launchctl bootstrap gui/$(id -u) " & plist & " 2>/dev/null
		curl -fs -m 2 -o /dev/null " & address & " && exit 0
		sleep 0.5
	done; exit 1"
end startDashboard
