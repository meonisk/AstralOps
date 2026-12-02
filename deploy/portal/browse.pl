use strict;
use warnings;
use Fcntl qw(O_RDONLY O_DIRECTORY O_NOFOLLOW O_NONBLOCK);
use Encode qw(decode FB_CROAK);
use JSON::PP;
binmode STDOUT, ':raw';
my $query = decode("UTF-8",shift @ARGV);
my ($root, $mode, $offset, @parts) = @ARGV;
die "Invalid root" unless $root =~ m{^/};
chdir $root or die "Project directory unavailable";
my $leaf = $mode eq 'file' ? pop @parts : undef;
for my $part (@parts) {
    die "Invalid directory" if $part eq '' || $part eq '.' || $part eq '..' || $part =~ m{/};
    sysopen(my $dir, $part, O_RDONLY | O_DIRECTORY | O_NOFOLLOW) or die "Directory unavailable";
    chdir $dir or die "Directory unavailable";
}
sub small_text {
    my ($name, $size) = @_;
    return if $size > 65536;
    sysopen(my $fh, $name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK) or return;
    return unless -f $fh;
    my $bytes = '';
    my $count = read($fh,$bytes,65537);
    return unless defined $count && $count == $size && $bytes !~ /[\x00-\x08\x0e-\x1f]/;
    return eval { decode('UTF-8',$bytes,FB_CROAK) };
}
my $result;
if ($mode eq 'file') {
    die "Invalid file" unless defined $leaf && length $leaf && $leaf !~ m{/} && $leaf ne '.' && $leaf ne '..';
    sysopen(my $file, $leaf, O_RDONLY | O_NOFOLLOW | O_NONBLOCK) or die "File unavailable";
    die "Regular file required" unless -f $file;
    my $size = -s $file;
    my $bytes = '';
    my $count = sysread($file, $bytes, 65536);
    die "Read failed" unless defined $count;
    # A byte-limited preview can end inside a UTF-8 character.
    my $text = eval { decode('UTF-8', $bytes, FB_CROAK | Encode::LEAVE_SRC) };
    if (!defined($text) && $size > $count) {
        $bytes =~ s/[\xc2-\xf4][\x80-\xbf]{0,2}$//;
        $text = eval { decode('UTF-8',$bytes,FB_CROAK) };
    }
    $result = {size => $size, text => $text, truncated => $size > $count ? JSON::PP::true : JSON::PP::false};
    $result->{text} = undef if defined $text && $text =~ /[\x00-\x08\x0e-\x1f]/;
} else {
    opendir(my $dir, '.') or die "Directory unavailable";
    my @names;
    while (defined(my $name = readdir $dir)) {
        next if $name eq '.' || $name eq '..';
        my $label = eval { decode('UTF-8',$name,FB_CROAK) };
        next unless defined $label;
        push @names,$label unless length($query) && index(lc($label),lc($query)) < 0;
    }
    @names = sort { lc($a) cmp lc($b) || $a cmp $b } @names;
    my $total = scalar @names;
    my @slice = $offset < $total ? splice(@names,$offset,200) : ();
    my @page;
    for my $name (@slice) {
        my @stat = lstat Encode::encode('UTF-8',$name);
        next unless @stat;
        my $kind = -l _ ? 'link' : -d _ ? 'dir' : -f _ ? 'file' : 'special';
        push @page,{name=>$name,kind=>$kind,size=>$stat[7]};
    }
    @page = sort { ($b->{kind} eq 'dir') <=> ($a->{kind} eq 'dir')
        || lc($a->{name}) cmp lc($b->{name}) || $a->{name} cmp $b->{name} } @page;
    my %seeds;
    my $budget = 262144;
    if ($mode eq 'tree-cache') {
        for my $item (@page) {
            next unless $item->{kind} eq 'file' && $item->{size} <= $budget;
            my $text=small_text(Encode::encode('UTF-8',$item->{name}),$item->{size});
            if (defined $text) { $seeds{$item->{name}}=$text; $budget-=$item->{size}; }
        }
    }
    $result = {entries=>\@page, seeds=>\%seeds, total=>$total, next_offset=>$offset+@slice,
        truncated=>$offset+@slice<$total ? JSON::PP::true : JSON::PP::false};
}
print JSON::PP->new->utf8->encode($result);
