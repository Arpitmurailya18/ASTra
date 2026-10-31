#incldue<bits/stdc++.h>
using namespace std;

int main(){
	int n;
	cin>>n;
	
	vector<int> a(n);
	int sum=0;
	int i=0;
	while(n--){
		cin>>a[i];
		sum+=a[i];
		i++;
	}

	cout<<sum<<"\n";
	return 0;
}
