# One resumable page of the granted folder. Walk using directory descriptors;
# links, devices and changes of file type never expand the granted root.
use strict;
use warnings;
use Fcntl qw(O_RDONLY O_DIRECTORY O_NOFOLLOW O_NONBLOCK);
use Encode qw(encode decode FB_CROAK LEAVE_SRC);
use JSON::PP;
use Time::HiRes qw(time);

my $jobs = decode_json($ARGV[0]);
my $result = {pages=>[],files=>{},omitted=>0};
my ($bytes,$entries,$started) = (0,0,time);
sub enter {
    my ($path) = @_;
    chdir('/workspace') or die "Workspace unavailable";
    for my $part (split '/', encode('UTF-8',$path)) {
        return if $part eq '' || $part eq '.' || $part eq '..';
        sysopen(my $dir,$part,O_RDONLY|O_DIRECTORY|O_NOFOLLOW) or return;
        chdir($dir) or return;
    }
    return 1;
}
sub text_file {
    my ($name) = @_;
    sysopen(my $fh,$name,O_RDONLY|O_NOFOLLOW|O_NONBLOCK) or return;
    return unless -f $fh && -s $fh <= 65536;
    my $body = '';
    my $count = read($fh,$body,65537);
    return unless defined $count && $count <= 65536 && $count == -s $fh;
    return if $body =~ /[\x00-\x08\x0e-\x1f]/;
    return eval { decode('UTF-8',$body,FB_CROAK) };
}
binmode STDOUT, ':raw';
for my $job (@$jobs) {
    my ($path,$after) = @$job;
    my $page = {path=>$path,dirs=>[],after=>undef};
    push @{$result->{pages}},$page;
    unless (enter($path)) { $result->{omitted}++; next }
    opendir(my $dh,'.') or do { $result->{omitted}++; next };
    my $cursor = encode('UTF-8',$after);
    for my $raw (sort grep { $_ gt $cursor && $_ ne '.' && $_ ne '..' } readdir($dh)) {
        my $name = eval { decode('UTF-8',$raw,FB_CROAK|LEAVE_SRC) };
        unless (defined $name) { $result->{omitted}++; next }
        my $rel = length($path) ? "$path/$name" : $name;
        next if $name =~ /^(?:\.git|node_modules|DerivedDataCache|Intermediate)$/i;
        my @st = lstat $raw;
        if (@st && -d _ && length($rel)<2048) {
            push @{$page->{dirs}},$rel;
        } elsif (@st && -f _ && $st[7]<=65536 && length($rel)<2048) {
            my $text=text_file($raw);
            if (defined $text) { $result->{files}{$rel}=$text; $bytes+=$st[7] }
            else { $result->{omitted}++ }
        } else { $result->{omitted}++ }
        if (++$entries>=4000 || $bytes>=1048576 || time-$started>2) {
            $page->{after}=$name;
            print encode_json($result);
            exit;
        }
    }
}
print encode_json($result);
